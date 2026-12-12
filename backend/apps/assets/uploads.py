"""``POST /assets`` (MODULE_CONTRACTS 15.2): streaming receive, type decision, dedupe, limits."""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from django.core.files.uploadedfile import UploadedFile
from django.core.files.uploadhandler import FileUploadHandler
from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone

from apps.accounts.interfaces import connection_status
from apps.assets import conf, errors, service, sniff, storage
from apps.assets.models import Asset
from apps.assets.textutil import clean_file_name, final_file_name, norm, split_extension
from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import JobRequestData
from apps.posts import interfaces as posts


class SpoolHandler(FileUploadHandler):
    """Writes the ``file`` part straight to a temporary ``.part`` file while counting bytes and
    hashing; stops at once when the byte limit is passed."""

    def __init__(self, request: Any, limit: int) -> None:
        super().__init__(request)
        self.limit = limit
        self.tmp: Path | None = None
        self.name = ""
        self.size = 0
        self.sha = hashlib.sha256()
        self.files_seen = 0
        self.extra_files = False
        self._active = False
        self._handle: Any = None

    def new_file(self, *args: Any, **kwargs: Any) -> None:
        super().new_file(*args, **kwargs)
        self.files_seen += 1
        self._active = self.files_seen == 1 and self.field_name == "file"
        if not self._active:
            self.extra_files = True
            return
        self.name = str(self.file_name or "")
        self.tmp = storage.new_tmp_path()
        self._handle = open(self.tmp, "wb")  # noqa: SIM115 - closed in file_complete/close

    def receive_data_chunk(self, raw_data: bytes, start: int) -> bytes | None:
        if self._active:
            self.size += len(raw_data)
            if self.size > self.limit:
                self.close()
                raise errors.too_large(conf.max_bytes())
            self.sha.update(raw_data)
            self._handle.write(raw_data)
        return None

    def file_complete(self, file_size: int) -> UploadedFile | None:
        if not self._active:
            return None
        self.close()
        return UploadedFile(file=None, name=self.name, content_type="", size=self.size)

    def close(self) -> None:
        if self._handle is not None:
            self._handle.close()
            self._handle = None


@dataclass
class Received:
    handler: SpoolHandler
    title: str | None = None
    consumed: bool = field(default=False)

    def cleanup(self) -> None:
        self.handler.close()
        if not self.consumed:
            storage.discard(self.handler.tmp)


def new_handler(request: Any) -> SpoolHandler:
    return SpoolHandler(request, conf.max_bytes())


def accept(owner_id: uuid.UUID, received: Received) -> tuple[Asset, int]:
    """Decide, dedupe, limit-check and store the received file. Returns (asset, 200 | 202)."""
    handler = received.handler
    tmp = handler.tmp
    if tmp is None and not handler.extra_files:
        raise errors.invalid("file", "file 필드에 올릴 파일이 필요합니다.")
    if handler.extra_files or tmp is None:
        raise errors.invalid("file", "파일은 한 번에 하나만 올릴 수 있습니다.")
    if handler.size < 1:
        raise errors.invalid("file", "빈 파일은 올릴 수 없습니다.")
    cleaned = clean_file_name(handler.name)
    stem, extension = split_extension(cleaned)
    try:
        detected = sniff.sniff(tmp, extension)
    except sniff.NotAllowed as exc:
        raise errors.type_not_allowed(exc.detected, exc.extension) from exc
    if detected.kind == "IMAGE":
        if handler.size > conf.image_max_bytes():
            raise errors.too_large(conf.image_max_bytes())
        assert detected.width is not None and detected.height is not None
        if (
            max(detected.width, detected.height) > conf.image_max_side()
            or detected.width * detected.height > conf.image_max_pixels()
        ):
            raise errors.image_too_large(detected.width, detected.height)
    digest = handler.sha.hexdigest()
    file_name = final_file_name(stem, detected.extension)
    title = received.title or final_file_name(stem, "")[:255]

    existing = _reuse_existing(owner_id, digest, tmp, received)
    if existing is not None:
        return existing, 200
    _check_quota(owner_id, handler.size)
    storage.place(tmp, owner_id, digest)
    received.consumed = True
    now = timezone.now()
    try:
        with transaction.atomic():
            asset = Asset.objects.create(
                owner_id=owner_id,
                title=title,
                search_norm=norm(f"{title} {file_name}"),
                file_name=file_name,
                kind=detected.kind,
                mime=detected.mime,
                size=handler.size,
                sha256=digest,
                width=detected.width,
                height=detected.height,
                state="PENDING",
                created_at=now,
                updated_at=now,
            )
            enqueue_if_connected(owner_id, asset.id)
    except IntegrityError:  # the same bytes arrived twice at once
        winner = Asset.objects.filter(owner_id=owner_id, sha256=digest).first()
        if winner is None:
            raise
        return _revive(winner), 200
    return asset, 202


def _reuse_existing(
    owner_id: uuid.UUID, digest: str, tmp: Path, received: Received
) -> Asset | None:
    existing = Asset.objects.filter(owner_id=owner_id, sha256=digest).first()
    if existing is None:
        return None
    if not storage.exists(owner_id, digest):  # the local copy was lost: heal it
        storage.place(tmp, owner_id, digest)
        received.consumed = True
    return _revive(existing)


def _revive(asset: Asset) -> Asset:
    with transaction.atomic():
        service.untrash(service.lock(asset.owner_id, asset.id))
    asset.refresh_from_db()
    return asset


def _check_quota(owner_id: uuid.UUID, incoming: int) -> None:
    rows = Asset.objects.filter(owner_id=owner_id)
    if rows.count() >= conf.max_count():
        raise errors.limit_exceeded(conf.max_count(), "자산 개수")
    used = rows.aggregate(total=Sum("size"))["total"] or 0
    if used + incoming > conf.quota_bytes():
        raise errors.limit_exceeded(conf.quota_bytes(), "자산 저장 용량")


# --- ASSET_UPLOAD intake --------------------------------------------------------------------


def drive_connected(owner_id: uuid.UUID) -> bool:
    return connection_status(owner_id, "GOOGLE_DRIVE").status == "CONNECTED"


def enqueue_upload(owner_id: uuid.UUID, asset_id: uuid.UUID) -> bool:
    """File (or find) the ``ASSET_UPLOAD`` job and note it on the asset. Raises the A10 code
    when Drive is not connected. Returns True when a new job was created."""
    view = jobs.enqueue(
        JobRequestData(kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=asset_id),
        owner_id=owner_id,
        origin="internal",
        dedupe_key=f"ASSET_UPLOAD:{asset_id}",
    )
    previous = Asset.objects.filter(pk=asset_id).values_list("job_id", flat=True).first()
    now = timezone.now()
    fields: dict[str, Any] = {"job_id": view.id, "upload_enqueued_at": now}
    Asset.objects.filter(pk=asset_id).update(**fields)
    Asset.objects.filter(pk=asset_id, state="FAILED").update(state="PENDING")
    return previous != view.id


def enqueue_if_connected(owner_id: uuid.UUID, asset_id: uuid.UUID) -> None:
    if jobs.get_registration("ASSET_UPLOAD") is None or not drive_connected(owner_id):
        return
    enqueue_upload(owner_id, asset_id)


def validate_asset_upload(request: JobRequestData, owner_id: uuid.UUID) -> None:
    """Intake check of the job (no external call): owner, state, connection (15.3)."""
    assert request.asset_id is not None
    asset = Asset.objects.filter(owner_id=owner_id, id=request.asset_id).first()
    if asset is None:
        raise errors.not_found()
    if asset.state == "READY":
        raise errors.invalid("asset_id", "이미 Drive에 보관된 자산입니다.")
    posts.ensure_drive_connected(owner_id)

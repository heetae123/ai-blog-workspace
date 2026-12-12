"""Files of other modules in Drive (S3/S4 additions of 14.9): ``put_verified``, ``get_verified``,
``trash_verified`` and ``trash_post_files``. Same rules as the post originals: reserved IDs, the
connection and account checks of 14.5, SHA-256 verified after every write."""

from __future__ import annotations

import hashlib
import re
import uuid

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.interfaces import report_connection_result
from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import (
    DriveAdapter,
    DriveConflict,
    DriveError,
    DriveNotFound,
)
from apps.drive.dto import PostDriveFiles
from apps.drive.models import DriveAssetFile, DriveJobIntent, DrivePostFile, DriveVersion
from apps.drive.sync import remote_sha256
from apps.posts.interfaces import ExternalRef

LOGICAL_ID = re.compile(r"^assets/([0-9a-fA-F-]{36})/([^/\\]{1,200})$")
MAX_BYTES_DEFAULT = 8 * 1024 * 1024


def _row(
    adapter: DriveAdapter, owner_id: uuid.UUID, logical_id: str, asset: uuid.UUID
) -> DriveAssetFile:
    row = DriveAssetFile.objects.filter(owner_id=owner_id, logical_id=logical_id).first()
    if row is not None:
        return row
    folder_id, file_id = adapter.generate_ids(2)
    try:
        with transaction.atomic():
            return DriveAssetFile.objects.create(
                owner_id=owner_id,
                logical_id=logical_id,
                asset_uuid=asset,
                folder_id=folder_id,
                file_id=file_id,
            )
    except IntegrityError:
        return DriveAssetFile.objects.get(owner_id=owner_id, logical_id=logical_id)


def put_verified(
    *,
    owner_id: uuid.UUID,
    logical_id: str,
    content: bytes,
    expected_sha256: str,
    mime_type: str,
    prior_ref: ExternalRef | None = None,
) -> ExternalRef:
    """Upload ``content`` as ``assets/<asset_uuid>/<name>`` and return the verified reference.
    Content above 5 MiB goes through the adapter's resumable protocol."""
    match = LOGICAL_ID.match(logical_id)
    if match is None:
        raise errors.invalid(
            "logical_id", "logical_id는 assets/<asset_uuid>/<파일 이름> 형식이어야 합니다."
        )
    try:
        asset = uuid.UUID(match.group(1))
    except ValueError as exc:
        raise errors.invalid("logical_id", "asset_uuid가 올바르지 않습니다.") from exc
    name = match.group(2)
    if hashlib.sha256(content).hexdigest() != expected_sha256:
        raise errors.invalid("expected_sha256", "내용의 SHA-256이 expected_sha256과 다릅니다.")
    roots.ensure_usable(owner_id)
    adapter = get_adapter(owner_id)
    try:
        if prior_ref is not None:
            try:
                existing = adapter.get_file(prior_ref.file_id)
                if not existing.trashed and remote_sha256(adapter, existing) == expected_sha256:
                    return ExternalRef(existing.id, expected_sha256, timezone.now())
            except DriveNotFound:
                pass
        root = roots.ensure_root(adapter, owner_id)
        row = _row(adapter, owner_id, logical_id, asset)
        _ensure_asset_folder(adapter, root.assets_folder_id, row)
        props = {
            "aibw_kind": "asset",
            "aibw_env": root.env,
            "aibw_asset_id": str(asset),
            "aibw_file_sha256": expected_sha256,
        }
        remote = None
        if row.file_created:
            try:
                remote = adapter.get_file(row.file_id)
                if remote.trashed:
                    remote = None
            except DriveNotFound:
                remote = None
            if remote is None:  # the old file is gone: a new one under a new reserved ID
                (new_id,) = adapter.generate_ids(1)
                DriveAssetFile.objects.filter(pk=row.pk).update(file_id=new_id, file_created=False)
                row.refresh_from_db()
        if remote is None:
            try:
                remote = adapter.create_file(
                    file_id=row.file_id,
                    name=name,
                    parent_id=row.folder_id,
                    content=content,
                    mime_type=mime_type,
                    app_properties=props,
                )
            except DriveConflict:  # response of an earlier attempt was lost
                remote = adapter.get_file(row.file_id)
            DriveAssetFile.objects.filter(pk=row.pk).update(file_created=True)
        elif remote_sha256(adapter, remote) != expected_sha256:
            remote = adapter.update_file(
                row.file_id, content=content, mime_type=mime_type, app_properties=props
            )
        if remote_sha256(adapter, adapter.get_file(row.file_id)) != expected_sha256:
            raise errors.verify_mismatch()
        DriveAssetFile.objects.filter(pk=row.pk).update(file_sha256=expected_sha256)
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    except roots.FolderGone as gone:
        raise errors.folder_unavailable(gone.state) from gone
    report_connection_result(owner_id, "GOOGLE_DRIVE", "OK")
    return ExternalRef(row.file_id, expected_sha256, timezone.now())


def _ensure_asset_folder(adapter: DriveAdapter, assets_folder_id: str, row: DriveAssetFile) -> None:
    if row.folder_created:
        return
    try:
        adapter.create_folder(
            file_id=row.folder_id,
            name=str(row.asset_uuid),
            parent_id=assets_folder_id,
            app_properties={"aibw_kind": "asset_folder", "aibw_asset_id": str(row.asset_uuid)},
        )
    except DriveConflict:
        pass
    except DriveNotFound as exc:
        raise roots.FolderGone("MISSING") from exc
    DriveAssetFile.objects.filter(pk=row.pk).update(folder_created=True)
    row.folder_created = True


def get_verified(
    *, owner_id: uuid.UUID, ref: ExternalRef, max_bytes: int = MAX_BYTES_DEFAULT
) -> bytes:
    """Download the file and check its SHA-256 against ``ref.file_sha256``."""
    roots.ensure_usable(owner_id)
    adapter = get_adapter(owner_id)
    try:
        data = adapter.download(ref.file_id, max_bytes=max_bytes)
    except DriveNotFound as exc:
        raise errors.original_missing() from exc
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    if hashlib.sha256(data).hexdigest() != ref.file_sha256:
        raise errors.verify_mismatch()
    return data


def trash_verified(*, owner_id: uuid.UUID, ref: ExternalRef) -> None:
    """Move the file to the Drive trash; a file that is already gone counts as done."""
    roots.ensure_usable(owner_id)
    adapter = get_adapter(owner_id)
    try:
        adapter.trash_file(ref.file_id)
    except DriveNotFound:
        return
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc


def trash_post_files(*, owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    """``POST_DELETE`` step 4 (19.5): the post's Drive folder (original and ``versions/``) goes to
    the Drive trash, then the post's rows (``DrivePostFile``, ``DriveVersion``, ``DriveJobIntent``)
    are deleted. Drive 404 or an already trashed folder count as done; no rows means nothing to
    do. A failure leaves the rows so the call can be repeated."""
    pf = DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).first()
    if pf is None:
        return
    if pf.folders_created and pf.post_folder_id:
        roots.ensure_usable(owner_id)
        adapter = get_adapter(owner_id)
        try:
            adapter.trash_file(pf.post_folder_id)
        except DriveNotFound:
            pass
        except DriveError as exc:
            raise errors.to_app_error(exc, owner_id) from exc
    forget_post_files(owner_id=owner_id, post_id=post_id)


def forget_post_files(*, owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """Delete the post's A05 rows without touching Drive (the files stay there, unreferenced).
    Returns the number of rows removed."""
    with transaction.atomic():
        removed = 0
        removed += DriveVersion.objects.filter(owner_id=owner_id, post_id=post_id).delete()[0]
        removed += DriveJobIntent.objects.filter(owner_id=owner_id, post_id=post_id).delete()[0]
        removed += DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).delete()[0]
    return removed


def post_drive_files(owner_id: uuid.UUID, post_id: uuid.UUID) -> PostDriveFiles:
    """Database only: is there a file mapping for the post, and how many versions."""
    return PostDriveFiles(
        present=DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).exists(),
        version_count=DriveVersion.objects.filter(owner_id=owner_id, post_id=post_id).count(),
    )

"""``ASSET_UPLOAD`` executor (MODULE_CONTRACTS 15.3): local copy to a verified Drive copy."""

from __future__ import annotations

import hashlib
import uuid

from django.utils import timezone

from apps.assets import errors, storage, uploads
from apps.assets.models import Asset
from apps.drive import interfaces as drive
from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import Done, JobCancelled, JobContext, JobRequestData, NeedsReview
from apps.posts.interfaces import ExternalRef
from shared.errors import AppError

MAX_ATTEMPTS = 5
PERMISSION_MESSAGE = "Google Drive가 접근 권한을 거부했습니다. 권한을 확인한 뒤 다시 시도해 주세요."


def concurrency_key(request: JobRequestData) -> str | None:
    return f"asset:{request.asset_id}" if request.asset_id else None


def _set_state(asset_id: uuid.UUID, state: str) -> None:
    Asset.objects.filter(pk=asset_id).exclude(state="READY").update(
        state=state, updated_at=timezone.now()
    )


def handle_asset_upload(ctx: JobContext) -> Done | NeedsReview:
    asset_id = ctx.request.asset_id
    assert asset_id is not None
    try:
        return _run(ctx)
    except JobCancelled:
        _set_state(asset_id, "PENDING")
        raise
    except AppError as exc:
        if exc.code == "A05_DRIVE_PERMISSION_DENIED":
            asset = Asset.objects.filter(pk=asset_id).first()
            _set_state(asset_id, "REVIEW_REQUIRED")
            return NeedsReview(
                reason="PERMISSION_CHANGED",
                options=("RETRY",),
                message=PERMISSION_MESSAGE,
                details={
                    "asset_id": str(asset_id),
                    "title": asset.title if asset else "",
                    "size": asset.size if asset else 0,
                    "hash": asset.sha256 if asset else "",
                },
            )
        if not exc.retryable or ctx.attempt >= MAX_ATTEMPTS:
            _set_state(asset_id, "FAILED")
        raise


def _run(ctx: JobContext) -> Done:
    asset_id = ctx.request.asset_id
    assert asset_id is not None
    asset = Asset.objects.filter(pk=asset_id, owner_id=ctx.owner_id).first()
    if asset is None:
        raise errors.not_found()
    if asset.state == "READY" and asset.drive_file_id:
        return Done(
            {
                "asset_id": str(asset.id),
                "file_id": asset.drive_file_id,
                "file_sha256": asset.drive_file_sha256 or asset.sha256,
            }
        )
    _set_state(asset.id, "PENDING")

    ctx.set_step("load_blob")
    path = storage.blob_path(ctx.owner_id, asset.sha256)
    try:
        content = path.read_bytes()
    except OSError as exc:
        raise errors.blob_mismatch() from exc
    if hashlib.sha256(content).hexdigest() != asset.sha256:
        raise errors.blob_mismatch()
    ctx.checkpoint("load_blob", {"sha256": asset.sha256, "size": len(content)})

    ctx.check_cancelled()
    ctx.set_step("upload")
    prior = (
        ExternalRef(asset.drive_file_id, asset.drive_file_sha256 or asset.sha256, timezone.now())
        if asset.drive_file_id
        else None
    )
    ref = drive.put_verified(
        owner_id=ctx.owner_id,
        logical_id=f"assets/{asset.id}/{asset.file_name}",
        content=content,
        expected_sha256=asset.sha256,
        mime_type=asset.mime,
        prior_ref=prior,
    )
    ctx.checkpoint("upload", {"file_id": ref.file_id})

    ctx.set_step("record")
    Asset.objects.filter(pk=asset.id).update(
        drive_file_id=ref.file_id,
        drive_file_sha256=ref.file_sha256,
        drive_verified_at=ref.verified_at,
        state="READY",
        upload_auto_attempts=0,
        updated_at=timezone.now(),
    )
    return Done({"asset_id": str(asset.id), "file_id": ref.file_id, "file_sha256": ref.file_sha256})


def register_handlers() -> None:
    """Register ``ASSET_UPLOAD`` with A09 (idempotent for repeated ``ready()``)."""
    if jobs.get_registration("ASSET_UPLOAD") is not None:
        return
    jobs.register_handler(
        "ASSET_UPLOAD",
        handle_asset_upload,
        validate=uploads.validate_asset_upload,
        concurrency_key=concurrency_key,
        client_requestable=False,
        supersede_pending=False,
        max_attempts=MAX_ATTEMPTS,
    )

"""Asset bytes: the download response (MODULE_CONTRACTS 15.4) and local-or-Drive reads."""

from __future__ import annotations

import hashlib
import uuid
from typing import Any

from django.http import FileResponse, HttpResponse
from django.http.response import HttpResponseBase
from django.utils import timezone

from apps.assets import conf, errors, storage
from apps.assets.models import Asset
from apps.assets.sniff import TEXT_MIMES
from apps.assets.textutil import content_disposition
from apps.drive import interfaces as drive
from apps.posts.interfaces import ExternalRef
from shared.errors import AppError

CACHE_CONTROL = "private, max-age=31536000, immutable"
CSP = "default-src 'none'; sandbox"

_REASONS = {
    "A10_CONNECTION_NOT_CONNECTED": "DRIVE_NOT_CONNECTED",
    "A10_CONNECTION_REAUTH_REQUIRED": "REAUTH_REQUIRED",
    "A05_DRIVE_VERIFY_MISMATCH": "HASH_MISMATCH",
}


def recover_from_drive(asset: Asset, *, max_bytes: int) -> bytes:
    """The local file is gone: read the verified Drive copy, rewrite the local one."""
    if not asset.drive_file_id or not asset.drive_file_sha256:
        raise errors.asset_unavailable("NOT_UPLOADED")
    try:
        data = drive.get_verified(
            owner_id=asset.owner_id,
            ref=ExternalRef(
                asset.drive_file_id,
                asset.drive_file_sha256,
                asset.drive_verified_at or timezone.now(),
            ),
            max_bytes=max_bytes,
        )
    except AppError as exc:
        raise errors.asset_unavailable(_REASONS.get(exc.code, "DRIVE_ERROR")) from exc
    if hashlib.sha256(data).hexdigest() != asset.sha256:
        raise errors.asset_unavailable("HASH_MISMATCH")
    storage.write_bytes(asset.owner_id, asset.sha256, data)
    return data


def read_bytes(asset: Asset, *, max_bytes: int) -> bytes:
    """Local file first (SHA-256 checked), then Drive."""
    path = storage.blob_path(asset.owner_id, asset.sha256)
    try:
        data = path.read_bytes()
    except OSError:
        return recover_from_drive(asset, max_bytes=max_bytes)
    if hashlib.sha256(data).hexdigest() != asset.sha256:
        return recover_from_drive(asset, max_bytes=max_bytes)
    return data


def _etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    if header.strip() == "*":
        return True
    candidates = [part.strip() for part in header.split(",")]
    return any(c == etag or c == f"W/{etag}" for c in candidates)


def _common_headers(response: HttpResponseBase, asset: Asset) -> None:
    response["X-Content-Type-Options"] = "nosniff"
    response["Content-Security-Policy"] = CSP
    response["Cross-Origin-Resource-Policy"] = "same-origin"
    response["Accept-Ranges"] = "none"
    response["Cache-Control"] = CACHE_CONTROL
    response["ETag"] = f'"{asset.sha256}"'


def download_response(
    asset: Asset, *, disposition: str, if_none_match: str | None
) -> HttpResponseBase:
    etag = f'"{asset.sha256}"'
    if _etag_matches(if_none_match, etag):
        response = HttpResponse(status=304)
        _common_headers(response, asset)
        return response
    path = storage.blob_path(asset.owner_id, asset.sha256)
    if not path.is_file():
        recover_from_drive(asset, max_bytes=conf.max_bytes())
    content_type = asset.mime + ("; charset=utf-8" if asset.mime in TEXT_MIMES else "")
    handle: Any = open(path, "rb")  # noqa: SIM115 - closed by FileResponse
    streamed = FileResponse(handle, content_type=content_type)
    shown = "inline" if disposition == "inline" and asset.kind == "IMAGE" else "attachment"
    streamed["Content-Disposition"] = content_disposition(shown, asset.file_name)
    _common_headers(streamed, asset)
    return streamed


def asset_for_download(owner_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    asset = Asset.objects.filter(owner_id=owner_id, id=asset_id).first()
    if asset is None:
        raise errors.not_found()
    return asset

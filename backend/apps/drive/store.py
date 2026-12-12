"""A05's implementation of A03's ``OriginalStore`` (13.10, C05-STORE)."""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Literal

from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import DriveError, DriveNotFound
from apps.drive.models import DrivePostFile
from apps.drive.original import parse_original
from apps.drive.sync import remote_sha256
from apps.posts.interfaces import ExternalRef
from shared.errors import AppError


class DriveOriginalStore:
    def fetch_original(
        self, owner_id: uuid.UUID, post_id: uuid.UUID
    ) -> tuple[Mapping[str, Any], ExternalRef]:
        """The post's Drive original as a dict plus its reference. A03 verifies revision and
        hash against the post; this only reads and checks the file format."""
        roots.ensure_usable(owner_id)
        pf = DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).first()
        if pf is None or not pf.file_created or not pf.file_id:
            raise errors.original_missing()
        adapter = get_adapter(owner_id)
        try:
            remote = adapter.get_file(pf.file_id)
            if remote.trashed:
                raise errors.original_missing()
            data = adapter.download(pf.file_id)
        except DriveNotFound as exc:
            raise errors.original_missing() from exc
        except DriveError as exc:
            raise errors.to_app_error(exc, owner_id) from exc
        parsed = parse_original(data, verify_hash=False)
        return dict(parsed.raw), ExternalRef(
            pf.file_id, hashlib.sha256(data).hexdigest(), datetime.now(UTC)
        )

    def check_original(
        self, owner_id: uuid.UUID, post_id: uuid.UUID, file_sha256: str
    ) -> Literal["SAME", "CHANGED", "UNAVAILABLE"]:
        """Metadata check for ``recheck=true`` reads (13.4): is the Drive file still the one that
        was verified?"""
        try:
            roots.ensure_usable(owner_id)
            pf = DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).first()
            if pf is None or not pf.file_created or not pf.file_id:
                return "CHANGED"
            adapter = get_adapter(owner_id)
            try:
                remote = adapter.get_file(pf.file_id)
            except DriveNotFound:
                return "CHANGED"
            if remote.trashed:
                return "CHANGED"
            return "SAME" if remote_sha256(adapter, remote) == file_sha256 else "CHANGED"
        except (DriveError, AppError):
            return "UNAVAILABLE"


STORE = DriveOriginalStore()

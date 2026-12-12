"""Test-only stand-ins for A05 (OriginalStore) and A06 (AssetUsageSink)."""

from __future__ import annotations

import json
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from hashlib import sha256
from typing import Any, Literal

from apps.posts import interfaces
from apps.posts.interfaces import ExternalRef, OriginalFile
from shared.errors import AppError


class FakeDrive:
    """Keeps uploaded originals in memory like Drive keeps files; failures can be injected."""

    def __init__(self) -> None:
        self.files: dict[uuid.UUID, tuple[bytes, str]] = {}
        self.fail_with: AppError | None = None
        self.check_result: Literal["SAME", "CHANGED", "UNAVAILABLE"] | None = None
        self.fetches = 0

    def upload(self, original: OriginalFile) -> ExternalRef:
        file_id = f"file-{original.post_id}"
        self.files[original.post_id] = (original.content, file_id)
        return ExternalRef(file_id, sha256(original.content).hexdigest(), datetime.now(UTC))

    def fetch_original(
        self, owner_id: uuid.UUID, post_id: uuid.UUID
    ) -> tuple[Mapping[str, Any], ExternalRef]:
        self.fetches += 1
        if self.fail_with is not None:
            raise self.fail_with
        if post_id not in self.files:
            raise AppError("A05_ORIGINAL_MISSING", 502, "원본 없음")
        content, file_id = self.files[post_id]
        ref = ExternalRef(file_id, sha256(content).hexdigest(), datetime.now(UTC))
        return json.loads(content), ref

    def check_original(
        self, owner_id: uuid.UUID, post_id: uuid.UUID, file_sha256: str
    ) -> Literal["SAME", "CHANGED", "UNAVAILABLE"]:
        if self.check_result is not None:
            return self.check_result
        if post_id not in self.files:
            return "CHANGED"
        return "SAME" if sha256(self.files[post_id][0]).hexdigest() == file_sha256 else "CHANGED"


class FakeSink:
    """Records what A03 tells A06 and can refuse assets."""

    def __init__(self) -> None:
        self.checked: list[tuple[tuple[uuid.UUID, ...], str]] = []
        self.recorded: list[tuple[uuid.UUID, int, tuple[uuid.UUID, ...]]] = []
        self.refuse: set[uuid.UUID] = set()
        self.node_kinds: list[dict[uuid.UUID, frozenset[str]]] = []

    def check_assets(
        self,
        owner_id: uuid.UUID,
        asset_ids: Sequence[uuid.UUID],
        *,
        origin: str,
        node_kinds: Mapping[uuid.UUID, frozenset[str]] | None = None,
    ) -> None:
        self.checked.append((tuple(asset_ids), origin))
        self.node_kinds.append(dict(node_kinds or {}))
        bad = [a for a in asset_ids if a in self.refuse]
        if bad:
            raise AppError(
                "A06_ASSET_NOT_USABLE",
                422,
                "쓸 수 없는 자산",
                False,
                {"asset_ids": [str(a) for a in bad], "reasons": ["NOT_FOUND"] * len(bad)},
            )

    def record_usage(
        self, owner_id: uuid.UUID, post_id: uuid.UUID, revision: int, asset_ids: Sequence[uuid.UUID]
    ) -> None:
        self.recorded.append((post_id, revision, tuple(asset_ids)))


def sync_like_a05(owner_id: uuid.UUID, post_id: uuid.UUID, drive: FakeDrive) -> OriginalFile:
    """What the A05 DRIVE_SYNC executor does: build, upload, reconcile (13.5)."""
    post = interfaces.authorized_post(owner_id, post_id)
    original = interfaces.build_original(owner_id, post_id, post.revision)
    assert original is not None
    ref = drive.upload(original)
    interfaces.reconcile_verified(owner_id, post_id, post.revision, original.content_hash, ref)
    return original

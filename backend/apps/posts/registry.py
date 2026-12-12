"""Ports other modules plug into A03 (13.10): the Drive original store and the asset usage sink."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Literal, Protocol
from uuid import UUID

from django.core.exceptions import ImproperlyConfigured

from apps.posts.dto import ExternalRef

UsageOrigin = Literal["DRAFT", "IMPORT", "DUPLICATE", "VERSION_RESTORE", "ACCEPT_REMOTE", "REBUILD"]


class OriginalStore(Protocol):
    """Implemented and registered by A05."""

    def fetch_original(
        self, owner_id: UUID, post_id: UUID
    ) -> tuple[Mapping[str, Any], ExternalRef]: ...

    def check_original(
        self, owner_id: UUID, post_id: UUID, file_sha256: str
    ) -> Literal["SAME", "CHANGED", "UNAVAILABLE"]: ...


class AssetUsageSink(Protocol):
    """Implemented and registered by A06."""

    def check_assets(
        self,
        owner_id: UUID,
        asset_ids: Sequence[UUID],
        *,
        origin: UsageOrigin,
        node_kinds: Mapping[UUID, frozenset[str]] | None = None,
    ) -> None: ...

    def record_usage(
        self, owner_id: UUID, post_id: UUID, revision: int, asset_ids: Sequence[UUID]
    ) -> None: ...


_original_store: OriginalStore | None = None
_asset_sink: AssetUsageSink | None = None


def register_original_store(store: OriginalStore) -> None:
    global _original_store
    if _original_store is not None and _original_store is not store:
        raise ImproperlyConfigured("An A03 OriginalStore is already registered")
    _original_store = store


def register_asset_usage_sink(sink: AssetUsageSink) -> None:
    global _asset_sink
    if _asset_sink is not None and _asset_sink is not sink:
        raise ImproperlyConfigured("An A03 AssetUsageSink is already registered")
    _asset_sink = sink


def original_store() -> OriginalStore | None:
    return _original_store


def asset_sink() -> AssetUsageSink | None:
    return _asset_sink

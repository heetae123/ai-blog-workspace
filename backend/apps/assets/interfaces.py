"""Public A06 contract for other modules (C06-ASSET, MODULE_CONTRACTS 15.7).

Other modules import only from here, never the models or services of apps.assets.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime

from django.utils import timezone

from apps.assets import conf, downloads, errors, references, scheduler, service, usage
from apps.assets.dto import AssetView, PostUsageSummary, PublishAsset, ReferenceView
from apps.assets.models import Asset, PostReference
from apps.assets.sniff import ALLOWED
from apps.assets.textutil import publish_name

_EXTENSION_OF_MIME = {row[0]: row[2] for row in ALLOWED.values()}


def authorized_asset(
    owner_id: uuid.UUID, asset_id: uuid.UUID, *, allow_trashed: bool = False
) -> AssetView:
    """NOT_FOUND for a missing or foreign asset; A06_ASSET_NOT_USABLE for a trashed one."""
    view = service.get_view(owner_id, asset_id)
    if view.trashed and not allow_trashed:
        raise errors.asset_not_usable({asset_id: "TRASHED"})
    return view


def list_assets(owner_id: uuid.UUID, asset_ids: Sequence[uuid.UUID]) -> list[AssetView]:
    """Views of the owner's assets among ``asset_ids`` (trashed ones included); unknown IDs drop."""
    rows = service.with_counts(Asset.objects.filter(owner_id=owner_id, id__in=list(asset_ids)))
    by_id = {a.id: service.to_view(a) for a in rows}
    return [by_id[i] for i in dict.fromkeys(asset_ids) if i in by_id]


def read_asset_bytes(owner_id: uuid.UUID, asset_id: uuid.UUID, *, max_bytes: int) -> bytes:
    """Local file first, then the verified Drive copy; SHA-256 checked. A06_ASSET_UNAVAILABLE."""
    asset = downloads.asset_for_download(owner_id, asset_id)
    if asset.size > max_bytes:
        raise errors.too_large(max_bytes)
    return downloads.read_bytes(asset, max_bytes=max(max_bytes, 1))


def prepare_publish_assets(
    owner_id: uuid.UUID, asset_ids: Sequence[uuid.UUID]
) -> list[PublishAsset]:
    """A07: owner, trash and size checks; the result is sorted by ``publish_name``."""
    unique = list(dict.fromkeys(asset_ids))
    found = {a.id: a for a in Asset.objects.filter(owner_id=owner_id, id__in=unique)}
    reasons: dict[uuid.UUID, str] = {}
    for asset_id in unique:
        asset = found.get(asset_id)
        if asset is None:
            reasons[asset_id] = "NOT_FOUND"
        elif asset.trashed:
            reasons[asset_id] = "TRASHED"
        elif asset.size > conf.publish_max_bytes():
            reasons[asset_id] = "TOO_LARGE"
    if reasons:
        raise errors.asset_not_usable(reasons)
    result = [
        PublishAsset(
            asset_id=a.id,
            kind=a.kind,  # type: ignore[arg-type]
            mime=a.mime,
            size=a.size,
            sha256=a.sha256,
            publish_name=publish_name(a.sha256, a.file_name, _EXTENSION_OF_MIME[a.mime]),
        )
        for a in found.values()
    ]
    return sorted(result, key=lambda p: (p.publish_name, str(p.asset_id)))


def post_references(owner_id: uuid.UUID, post_id: uuid.UUID) -> list[ReferenceView]:
    links = list(
        PostReference.objects.filter(post_id=post_id, reference__owner_id=owner_id)
        .select_related("reference")
        .order_by("-linked_at", "-reference_id")
    )
    counts = {
        r.id: r.post_n  # type: ignore[attr-defined]
        for r in references.with_counts(
            references.Reference.objects.filter(id__in=[link.reference_id for link in links])
        )
    }
    views = []
    for link in links:
        link.reference.post_n = counts.get(link.reference_id, 0)  # type: ignore[attr-defined]
        views.append(references.to_view(link.reference, link.linked_at))
    return views


def release_post_usage(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    """S5 ``POST_DELETE``: drop the post's usage rows and reference links (assets stay)."""
    usage.release_post_usage(owner_id, post_id)


def post_usage_summary(owner_id: uuid.UUID, post_id: uuid.UUID) -> PostUsageSummary:
    """S5 (A11 deletion preview): current asset uses, assets only this post uses, links."""
    return usage.post_usage_summary(owner_id, post_id)


def enqueue_due_uploads(now: datetime | None = None) -> int:
    """Scheduler pass: file ``ASSET_UPLOAD`` for pending/failed assets of connected owners."""
    return scheduler.enqueue_due_uploads(now or timezone.now())


__all__ = [
    "AssetView",
    "PostUsageSummary",
    "PublishAsset",
    "ReferenceView",
    "authorized_asset",
    "enqueue_due_uploads",
    "list_assets",
    "post_references",
    "post_usage_summary",
    "prepare_publish_assets",
    "read_asset_bytes",
    "release_post_usage",
]

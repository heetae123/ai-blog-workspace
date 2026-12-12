"""Usage records written through A03's ``AssetUsageSink`` (MODULE_CONTRACTS 15.5)."""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence

from django.db import transaction
from django.utils import timezone

from apps.assets import errors, service
from apps.assets.dto import PostUsageSummary
from apps.assets.models import Asset, AssetUsage, PostReference
from apps.posts.interfaces import UsageOrigin

LENIENT_ORIGINS: frozenset[str] = frozenset({"VERSION_RESTORE", "ACCEPT_REMOTE", "REBUILD"})


class UsageSink:
    """Implements the A03 ``AssetUsageSink`` protocol."""

    def check_assets(
        self,
        owner_id: uuid.UUID,
        asset_ids: Sequence[uuid.UUID],
        *,
        origin: UsageOrigin,
        node_kinds: Mapping[uuid.UUID, frozenset[str]] | None = None,
    ) -> None:
        unique = list(dict.fromkeys(asset_ids))
        if not unique:
            return
        found = {
            row[0]: row
            for row in Asset.objects.filter(id__in=unique).values_list(
                "id", "owner_id", "trashed", "kind"
            )
        }
        lenient = origin in LENIENT_ORIGINS
        reasons: dict[uuid.UUID, str] = {}
        for asset_id in unique:
            row = found.get(asset_id)
            if row is None:
                if not lenient:
                    reasons[asset_id] = "NOT_FOUND"
            elif row[1] != owner_id:
                reasons[asset_id] = "NOT_FOUND"  # never reveal another owner's asset
            elif row[2] and not lenient:
                reasons[asset_id] = "TRASHED"
            elif (
                not lenient
                and row[3] != "IMAGE"
                and "image" in (node_kinds or {}).get(asset_id, ())
            ):
                reasons[asset_id] = "KIND_MISMATCH"  # a FILE asset in an image node (15.5)
        if reasons:
            raise errors.asset_not_usable(reasons)

    def record_usage(
        self,
        owner_id: uuid.UUID,
        post_id: uuid.UUID,
        revision: int,
        asset_ids: Sequence[uuid.UUID],
    ) -> None:
        unique = list(dict.fromkeys(asset_ids))
        now = timezone.now()
        with transaction.atomic():
            assets = list(
                Asset.objects.select_for_update()
                .filter(owner_id=owner_id, id__in=unique)
                .order_by("id")
            )
            by_id = {a.id: a for a in assets}
            existing = {
                u.asset_id: u
                for u in AssetUsage.objects.filter(post_id=post_id, asset_id__in=list(by_id))
            }
            for asset_id, asset in by_id.items():
                service.untrash(asset)
                usage = existing.get(asset_id)
                if usage is None:
                    AssetUsage.objects.create(
                        asset_id=asset_id,
                        post_id=post_id,
                        first_revision=revision,
                        last_revision=revision,
                        current=True,
                        updated_at=now,
                    )
                else:
                    usage.last_revision, usage.current, usage.updated_at = revision, True, now
                    usage.save(update_fields=["last_revision", "current", "updated_at"])
            AssetUsage.objects.filter(
                post_id=post_id, asset__owner_id=owner_id, current=True
            ).exclude(asset_id__in=list(by_id)).update(current=False, updated_at=now)


SINK = UsageSink()


def release_post_usage(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    """``POST_DELETE``: drop the post's usage rows and reference links. Assets stay."""
    with transaction.atomic():
        AssetUsage.objects.filter(post_id=post_id, asset__owner_id=owner_id).delete()
        PostReference.objects.filter(post_id=post_id, reference__owner_id=owner_id).delete()


def post_usage_summary(owner_id: uuid.UUID, post_id: uuid.UUID) -> PostUsageSummary:
    current = AssetUsage.objects.filter(post_id=post_id, current=True, asset__owner_id=owner_id)
    asset_ids = list(current.values_list("asset_id", flat=True))
    shared = set(
        AssetUsage.objects.filter(asset_id__in=asset_ids, current=True)
        .exclude(post_id=post_id)
        .values_list("asset_id", flat=True)
    )
    return PostUsageSummary(
        asset_usages=len(asset_ids),
        exclusive_assets=len([a for a in asset_ids if a not in shared]),
        reference_links=PostReference.objects.filter(
            post_id=post_id, reference__owner_id=owner_id
        ).count(),
    )

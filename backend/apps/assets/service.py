"""Asset rows: views, lists, rename, trash, restore, permanent delete (MODULE_CONTRACTS 15)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from django.db import transaction
from django.db.models import Count, IntegerField, OuterRef, Q, QuerySet, Subquery
from django.db.models.functions import Coalesce
from django.utils import timezone

from apps.assets import conf, errors, storage
from apps.assets.dto import AssetView
from apps.assets.models import Asset, AssetUsage, Reference
from apps.assets.textutil import decode_cursor, encode_cursor, terms
from apps.drive import interfaces as drive
from apps.jobs import interfaces as jobs
from apps.posts import interfaces as posts
from apps.posts.interfaces import ExternalRef
from shared.errors import AppError

ACTIVE_JOB_STATES = ("PENDING", "RUNNING", "RETRYING", "REVIEW_REQUIRED")
USAGE_LIST_MAX = 200
BLOCKER_POST_IDS = 20


def with_counts(queryset: QuerySet[Asset]) -> QuerySet[Asset]:
    usage = (
        AssetUsage.objects.filter(asset=OuterRef("pk"), current=True)
        .order_by()
        .values("asset")
        .annotate(c=Count("pk"))
        .values("c")
    )
    refs = (
        Reference.objects.filter(asset=OuterRef("pk"))
        .order_by()
        .values("asset")
        .annotate(c=Count("pk"))
        .values("c")
    )
    return queryset.annotate(
        usage_n=Coalesce(Subquery(usage, output_field=IntegerField()), 0),
        ref_n=Coalesce(Subquery(refs, output_field=IntegerField()), 0),
    )


def to_view(asset: Asset) -> AssetView:
    """``asset`` must come from a ``with_counts`` queryset."""
    return AssetView(
        id=asset.id,
        owner_id=asset.owner_id,
        title=asset.title,
        file_name=asset.file_name,
        kind=asset.kind,  # type: ignore[arg-type]
        mime=asset.mime,
        size=asset.size,
        hash=asset.sha256,
        width=asset.width,
        height=asset.height,
        state=asset.state,
        job_id=asset.job_id,
        inline=asset.kind == "IMAGE",
        publishable=(not asset.trashed) and asset.size <= conf.publish_max_bytes(),
        usage_count=getattr(asset, "usage_n", 0),
        reference_count=getattr(asset, "ref_n", 0),
        trashed=asset.trashed,
        trashed_at=asset.trashed_at,
        created_at=asset.created_at,
        updated_at=asset.updated_at,
    )


def owned(owner_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    """The owner's asset with counts, else 404."""
    asset = with_counts(Asset.objects.filter(owner_id=owner_id, id=asset_id)).first()
    if asset is None:
        raise errors.not_found()
    return asset


def lock(owner_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    asset = Asset.objects.select_for_update().filter(owner_id=owner_id, id=asset_id).first()
    if asset is None:
        raise errors.not_found()
    return asset


def get_view(owner_id: uuid.UUID, asset_id: uuid.UUID) -> AssetView:
    return to_view(owned(owner_id, asset_id))


# --- list -------------------------------------------------------------------------------------


def list_page(
    owner_id: uuid.UUID,
    *,
    kind: str | None,
    q: str | None,
    trashed: bool,
    unused: bool,
    limit: int,
    cursor: str | None,
) -> dict[str, Any]:
    fingerprint = f"{kind}|{q}|{trashed}|{unused}"
    queryset = with_counts(Asset.objects.filter(owner_id=owner_id, trashed=trashed))
    if kind:
        queryset = queryset.filter(kind=kind)
    for term in terms(q or ""):
        queryset = queryset.filter(search_norm__contains=term)
    if unused:
        queryset = queryset.filter(usage_n=0, ref_n=0)  # type: ignore[misc]
    if cursor:
        key = decode_cursor(cursor, fingerprint)
        try:
            when, ident = datetime.fromisoformat(key[0]), uuid.UUID(str(key[1]))
        except (ValueError, TypeError) as exc:
            raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
        queryset = queryset.filter(Q(created_at__lt=when) | Q(created_at=when, id__lt=ident))
    rows = list(queryset.order_by("-created_at", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = encode_cursor(
            {"h": fingerprint, "k": [last.created_at.isoformat(), str(last.id)]}
        )
    return {"items": [to_view(a).to_dict() for a in page], "next_cursor": next_cursor}


# --- changes ----------------------------------------------------------------------------------


def rename(owner_id: uuid.UUID, asset_id: uuid.UUID, title: str) -> AssetView:
    from apps.assets.textutil import norm

    with transaction.atomic():
        asset = lock(owner_id, asset_id)
        asset.title = title
        asset.search_norm = norm(f"{title} {asset.file_name}")
        asset.updated_at = timezone.now()
        asset.save(update_fields=["title", "search_norm", "updated_at"])
    return get_view(owner_id, asset_id)


def blockers(asset: Asset) -> tuple[list[uuid.UUID], int, list[uuid.UUID]]:
    """Posts whose current revision uses the asset (first 20, total) and FILE references."""
    current = AssetUsage.objects.filter(asset=asset, current=True)
    post_count = current.count()
    post_ids = list(
        current.order_by("post_id").values_list("post_id", flat=True)[:BLOCKER_POST_IDS]
    )
    reference_ids = list(
        Reference.objects.filter(asset=asset).order_by("id").values_list("id", flat=True)
    )
    return post_ids, post_count, reference_ids


def _raise_if_in_use(asset: Asset) -> None:
    post_ids, post_count, reference_ids = blockers(asset)
    if post_count or reference_ids:
        raise errors.asset_in_use(post_ids, post_count, reference_ids)


def trash(owner_id: uuid.UUID, asset_id: uuid.UUID) -> None:
    with transaction.atomic():
        asset = lock(owner_id, asset_id)
        if asset.trashed:
            return
        _raise_if_in_use(asset)
        now = timezone.now()
        asset.trashed, asset.trashed_at, asset.updated_at = True, now, now
        asset.save(update_fields=["trashed", "trashed_at", "updated_at"])


def untrash(asset: Asset) -> None:
    """Take a locked asset out of the trash (no-op when it is not trashed)."""
    if asset.trashed:
        asset.trashed, asset.trashed_at, asset.updated_at = False, None, timezone.now()
        asset.save(update_fields=["trashed", "trashed_at", "updated_at"])


def restore(owner_id: uuid.UUID, asset_id: uuid.UUID) -> AssetView:
    with transaction.atomic():
        untrash(lock(owner_id, asset_id))
    return get_view(owner_id, asset_id)


def upload_active(asset: Asset) -> bool:
    if asset.job_id is None:
        return False
    try:
        return jobs.get_job(asset.job_id, actor_id=asset.owner_id).state in ACTIVE_JOB_STATES
    except AppError:  # purged by retention
        return False


def delete_permanently(owner_id: uuid.UUID, asset_id: uuid.UUID) -> None:
    """Trashed assets only. Drive first (a failure leaves everything in place), then the rows,
    then the local file."""
    asset = fetch(owner_id, asset_id)
    if not asset.trashed:
        raise errors.asset_not_trashed()
    _raise_if_in_use(asset)
    if upload_active(asset):
        raise errors.asset_in_use([], 0, [], reason="UPLOAD_ACTIVE")
    with transaction.atomic():
        # Re-check under the row lock *before* the Drive copy is trashed: a restore or a new
        # usage in between must not leave a live asset with a trashed Drive copy (A06 L4). A Drive
        # failure raises out of the transaction and leaves every row in place.
        row = lock(owner_id, asset_id)
        if not row.trashed:
            raise errors.asset_not_trashed()
        _raise_if_in_use(row)
        if upload_active(row):
            raise errors.asset_in_use([], 0, [], reason="UPLOAD_ACTIVE")
        if row.drive_file_id and row.drive_file_sha256:
            drive.trash_verified(
                owner_id=owner_id,
                ref=ExternalRef(
                    row.drive_file_id,
                    row.drive_file_sha256,
                    row.drive_verified_at or timezone.now(),
                ),
            )
        AssetUsage.objects.filter(asset=row).delete()
        row.delete()
    storage.remove_blob(owner_id, asset.sha256)


def fetch(owner_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    asset = Asset.objects.filter(owner_id=owner_id, id=asset_id).first()
    if asset is None:
        raise errors.not_found()
    return asset


# --- usage report -----------------------------------------------------------------------------


def usage_report(owner_id: uuid.UUID, asset_id: uuid.UUID) -> dict[str, Any]:
    asset = owned(owner_id, asset_id)
    rows = list(
        AssetUsage.objects.filter(asset=asset).order_by("-current", "-last_revision", "post_id")[
            :USAGE_LIST_MAX
        ]
    )
    summaries = {
        s.id: s
        for s in posts.list_post_summaries(
            owner_id, post_ids=[r.post_id for r in rows], include_trashed=True
        )
    }
    post_items = [
        {
            "post_id": str(r.post_id),
            "title": summaries[r.post_id].title,
            "trashed": summaries[r.post_id].trashed,
            "current": r.current,
            "revision": r.last_revision,
        }
        for r in rows
        if r.post_id in summaries
    ]
    references = [
        {"reference_id": str(ref.id), "title": ref.title}
        for ref in Reference.objects.filter(asset=asset).order_by("-updated_at", "-id")[
            :USAGE_LIST_MAX
        ]
    ]
    trashable = asset.usage_n == 0 and asset.ref_n == 0  # type: ignore[attr-defined]
    return {
        "asset_id": str(asset.id),
        "posts": post_items,
        "references": references,
        "trashable": trashable,
    }

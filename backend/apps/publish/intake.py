"""Job intake checks, run inside the ``POST /jobs`` transaction without any external call (17.4,
17.6): ``validate_github_publish`` and ``validate_github_unpublish``."""

from __future__ import annotations

import uuid

from django.db import transaction
from django.utils import timezone

from apps.drive import interfaces as drive
from apps.jobs.interfaces import JobRequestData
from apps.posts import interfaces as posts
from apps.publish import errors, records
from apps.publish.models import Publication, PublishDestination, PublishPreview
from shared.errors import AppError

_IN_FLIGHT = ("PUBLISHING", "REVIEW_REQUIRED")


def _destination(owner_id: uuid.UUID, raw: str | None) -> PublishDestination | None:
    try:
        ident = uuid.UUID(str(raw))
    except ValueError:
        return None
    return PublishDestination.objects.filter(owner_id=owner_id, id=ident).first()


def validate_github_publish(request: JobRequestData, owner_id: uuid.UUID) -> None:
    from apps.converter import interfaces as converter

    assert request.post_id is not None and request.revision is not None
    # 404 for a missing or foreign post, before anything about previews is revealed.
    post = posts.authorized_post(owner_id, request.post_id, allow_trashed=True)
    destination = _destination(owner_id, request.destination_id)
    preview = None
    if destination is not None:
        # The hash leaves out the remote branch state (17.4), so several previews can share it.
        # The newest one reflects the branch as it is now: a path taken since then blocks.
        preview = (
            PublishPreview.objects.filter(
                owner_id=owner_id,
                post_id=request.post_id,
                destination=destination,
                revision=request.revision,
                preview_hash=request.approved_preview_hash,
            )
            .order_by("-created_at", "-id")
            .first()
        )
    if destination is None or preview is None:
        raise errors.preview_stale("NOT_FOUND")
    # A new request never reuses an expired preview, even one an earlier job was bound to; only
    # that job's own retry (which does not pass intake) may outlive the TTL.
    if preview.expires_at <= timezone.now():
        raise errors.preview_stale("EXPIRED")
    if preview.blocked:
        raise errors.preview_blocked()
    if post.trashed:
        raise AppError("A03_POST_TRASHED", 409, "휴지통에 있는 글은 발행할 수 없습니다.", False)
    if post.revision != request.revision:
        raise errors.preview_stale("REVISION_CHANGED")
    if not destination.active or preview.mode != destination.mode:
        raise errors.preview_stale("DESTINATION_CHANGED")
    if preview.converter_version != converter.converter_version():
        raise errors.preview_stale("CONVERTER_CHANGED")
    if {str(a) for a in request.approved_asset_ids} != set(preview.asset_ids):
        raise errors.preview_stale("ASSETS_CHANGED")
    errors.ensure_connected(owner_id)

    pub, _ = Publication.objects.get_or_create(
        post_id=request.post_id,
        destination=destination,
        defaults={"owner_id": owner_id, "path": preview.path, "title": post.title},
    )
    fields: dict[str, object] = {
        "state": "PUBLISHING",
        "operation": "PUBLISH",
        "mode": destination.mode,
        "revision": request.revision,
        "content_hash": preview.content_hash,
        "title": post.title,
        "pending_preview_id": preview.id,
        "review_remote_blob": "",
    }
    if pub.state not in _IN_FLIGHT:
        fields["prev_state"] = pub.state
        fields["prev_operation"] = pub.operation or ""
    if not pub.blob_sha and pub.state != "PR_OPEN":
        fields["path"] = preview.path
    records.save(pub, **fields)
    _request_preserved_version(owner_id, request, destination, pub)


def _request_preserved_version(
    owner_id: uuid.UUID,
    request: JobRequestData,
    destination: PublishDestination,
    pub: Publication,
) -> None:
    """Keep the PUBLISHED version of this revision (17.6). A failure only marks it not kept."""
    assert request.post_id is not None and request.revision is not None
    kept = True
    try:
        with transaction.atomic():
            drive.request_preserve_version(
                owner_id=owner_id,
                post_id=request.post_id,
                revision=request.revision,
                label="PUBLISHED",
                note=f"발행 요청: {destination.gh_owner}/{destination.repo}@{destination.branch}",
                idempotency_key=uuid.uuid5(request.idempotency_key, "publish-version"),
            )
    except AppError:
        kept = False
    records.save(pub, version_preserved=kept)


def validate_github_unpublish(request: JobRequestData, owner_id: uuid.UUID) -> None:
    assert request.post_id is not None
    destination = _destination(owner_id, request.destination_id)
    pub = (
        Publication.objects.select_related("destination")
        .filter(owner_id=owner_id, post_id=request.post_id, destination=destination)
        .first()
        if destination is not None
        else None
    )
    if pub is None or not records.on_branch(pub):
        raise errors.not_published()
    current = records.removable_paths(pub)
    if set(request.approved_paths) != set(current):
        raise errors.unpublish_paths_stale(current)
    errors.ensure_connected(owner_id)
    fields: dict[str, object] = {
        "state": "PUBLISHING",
        "operation": "UNPUBLISH",
        "mode": pub.destination.mode,
        "review_remote_blob": "",
    }
    if pub.state not in _IN_FLIGHT:
        fields["prev_state"] = pub.state
        fields["prev_operation"] = pub.operation or ""
    records.save(pub, **fields)

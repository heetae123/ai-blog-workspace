"""Shared helpers for ``Publication`` and ``PublishEvent`` rows (17.1, 17.7)."""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from typing import Any

from django.db.models import Max
from django.utils import timezone

from apps.posts import interfaces as posts
from apps.publish import content
from apps.publish.models import Publication, PublishEvent, PublishPreview
from shared.errors import AppError, ErrorCode

_PENDING_STATES = ("PUBLISHING", "REVIEW_REQUIRED", "FAILED")


def on_branch(pub: Publication) -> bool:
    """The post file is (as far as we know) on the destination branch."""
    return bool(pub.path) and bool(pub.blob_sha)


def other_branch_asset_paths(pub: Publication) -> set[str]:
    """Asset paths that other posts' publications on the same destination still need.

    That is every asset path of a publication that is on the branch (``PUBLISHED``/``PR_OPEN``
    with a blob), and the assets of a publish that is about to land: ``PUBLISHING`` (pending or
    running job), ``REVIEW_REQUIRED``, ``PR_OPEN`` and ``FAILED`` (retryable) ones, taken from
    their approved preview or pending files (AUD-11).
    """
    paths: set[str] = set()
    others = Publication.objects.filter(destination_id=pub.destination_id).exclude(pk=pub.pk)
    for other in others:
        if other.blob_sha:
            paths.update(a["path"] for a in other.assets)
        if other.operation == "UNPUBLISH" and other.state != "PR_OPEN":
            continue  # a withdrawal in flight brings no new asset
        paths.update(f["path"] for f in other.pending_files if f.get("kind") == "ASSET")
        if other.pending_preview_id and other.state in _PENDING_STATES:
            preview = PublishPreview.objects.filter(pk=other.pending_preview_id).first()
            if preview is not None:
                paths.update(f["path"] for f in preview.files if f.get("kind") == "ASSET")
    return paths


def removable_paths(pub: Publication) -> list[str]:
    """Paths a ``GITHUB_UNPUBLISH`` would delete: the post file and assets nobody else uses."""
    if not on_branch(pub):
        return []
    shared = other_branch_asset_paths(pub)
    paths = {pub.path} | {a["path"] for a in pub.assets if a["path"] not in shared}
    return sorted(paths)


def add_event(
    pub: Publication,
    outcome: str,
    *,
    operation: str | None = None,
    revision: int | None = None,
    commit_sha: str | None = None,
    pr_number: int | None = None,
    job_id: uuid.UUID | None = None,
    error_code: str | None = None,
) -> PublishEvent:
    destination = pub.destination
    return PublishEvent.objects.create(
        owner_id=pub.owner_id,
        post_id=pub.post_id,
        title=pub.title,
        destination=destination,
        destination_label=content.label(destination),
        operation=operation or pub.operation or "PUBLISH",
        mode=pub.mode,
        outcome=outcome,
        revision=revision if revision is not None else pub.revision,
        path=pub.path or "-",
        commit_sha=commit_sha or "",
        pr_number=pr_number,
        job_id=job_id,
        error_code=error_code or "",
    )


def save(pub: Publication, **fields: Any) -> None:
    for name, value in fields.items():
        setattr(pub, name, value)
    pub.updated_at = timezone.now()
    pub.save()


def recompute_published_revision(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    """Pass the highest ``published_revision`` of the post's publications to A03 (17.7)."""
    value = Publication.objects.filter(owner_id=owner_id, post_id=post_id).aggregate(
        m=Max("published_revision")
    )["m"]
    try:
        posts.set_published_revision(owner_id, post_id, value)
    except AppError as exc:
        if exc.code != ErrorCode.NOT_FOUND.name:  # a permanently deleted post is skipped
            raise


def asset_entries(files: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"asset_id": f["asset_id"], "path": f["path"], "blob_sha": f["blob_sha"]}
        for f in files
        if f["kind"] == "ASSET"
    ]

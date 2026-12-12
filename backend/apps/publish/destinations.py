"""Publish settings and the repository list (17.2)."""

from __future__ import annotations

import uuid
from typing import Any

from django.db import transaction
from django.db.models.functions import Lower
from django.utils import timezone

from apps.accounts.interfaces import report_connection_result
from apps.publish import errors
from apps.publish.adapters import get_adapter
from apps.publish.adapters.base import GitHubError, GitHubNotFound
from apps.publish.dto import destination_dict
from apps.publish.models import Publication, PublishDestination
from apps.publish.status import connection_label


def get_settings(owner_id: uuid.UUID) -> dict[str, Any]:
    rows = list(PublishDestination.objects.filter(owner_id=owner_id).order_by("-created_at"))
    active = next((d for d in rows if d.active), None)
    with_records = set(
        Publication.objects.filter(owner_id=owner_id).values_list("destination_id", flat=True)
    )
    past = [d for d in rows if not d.active and d.id in with_records][:50]
    return {
        "connection_status": connection_label(owner_id),
        "active": destination_dict(active) if active is not None else None,
        "past": [destination_dict(d) for d in past],
    }


def check_dirs(posts_dir: str, assets_dir: str) -> None:
    """17.2: ``assets_dir`` is never empty and lies below ``posts_dir`` (not equal to it)."""
    if not assets_dir:
        raise errors.invalid("assets_dir", "자산 폴더는 비워 둘 수 없습니다.")
    if posts_dir and not assets_dir.startswith(posts_dir + "/"):
        raise errors.invalid(
            "assets_dir", "자산 폴더는 글 폴더 아래여야 합니다(예: posts 와 posts/assets)."
        )


def put_settings(owner_id: uuid.UUID, data: dict[str, Any]) -> dict[str, Any]:
    check_dirs(data["posts_dir"], data["assets_dir"])
    errors.ensure_connected(owner_id)
    adapter = get_adapter(owner_id)
    try:
        try:
            info = adapter.get_repository(data["owner"], data["repo"])
        except GitHubNotFound as exc:
            raise errors.repo_not_found() from exc
        if not info.can_push:
            raise errors.repo_not_writable()
        try:
            adapter.get_branch(info.owner, info.name, data["branch"])
        except GitHubNotFound as exc:
            raise errors.branch_not_found() from exc
    except GitHubError as exc:
        raise errors.http_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GITHUB", "OK")  # a transient ERROR ends here (12.4)
    now = timezone.now()
    with transaction.atomic():
        existing = (
            PublishDestination.objects.select_for_update()
            .annotate(o=Lower("gh_owner"), r=Lower("repo"))
            .filter(
                owner_id=owner_id,
                o=info.owner.lower(),
                r=info.name.lower(),
                branch=data["branch"],
                posts_dir=data["posts_dir"],
                assets_dir=data["assets_dir"],
            )
            .first()
        )
        others = PublishDestination.objects.filter(owner_id=owner_id, active=True)
        if existing is not None:
            others = others.exclude(pk=existing.pk)
        others.update(active=False)
        if existing is not None:
            existing.active = True
            existing.mode = data["mode"]
            existing.private = info.private
            existing.verified_at = now
            existing.save()
        else:
            PublishDestination.objects.create(
                owner_id=owner_id,
                gh_owner=info.owner,
                repo=info.name,
                branch=data["branch"],
                posts_dir=data["posts_dir"],
                assets_dir=data["assets_dir"],
                mode=data["mode"],
                profile=data.get("profile", "GITHUB_REPOSITORY_VIEW"),
                active=True,
                private=info.private,
                verified_at=now,
            )
    return get_settings(owner_id)


def list_repositories(owner_id: uuid.UUID, cursor: str | None, limit: int) -> dict[str, Any]:
    page = 1
    if cursor:
        if not cursor.isdigit() or int(cursor) < 1:
            raise errors.invalid("cursor", "올바르지 않은 cursor입니다.")
        page = int(cursor)
    errors.ensure_connected(owner_id)
    try:
        items, has_next = get_adapter(owner_id).list_repositories(page=page, per_page=limit)
    except GitHubError as exc:
        raise errors.http_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GITHUB", "OK")
    return {
        "items": [
            {
                "owner": r.owner,
                "name": r.name,
                "private": r.private,
                "default_branch": r.default_branch,
                "can_push": r.can_push,
            }
            for r in items
        ],
        "next_cursor": str(page + 1) if has_next else None,
    }

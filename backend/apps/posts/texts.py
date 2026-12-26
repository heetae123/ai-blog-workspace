"""The texts of many posts at once, for searching in them (13.10, A13)."""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from django.db.models import F

from apps.posts.dto import PostTextData
from apps.posts.models import Post, PostReadCache, PostSnapshot
from apps.posts.textutil import text_blocks


def _version(revision: int, updated_at: datetime) -> str:
    """The time belongs to it: a backup that was restored gives out the same revisions again."""
    return f"{revision}@{updated_at.isoformat()}"


def versions(owner_id: uuid.UUID) -> list[tuple[uuid.UUID, str]]:
    posts = Post.objects.filter(owner_id=owner_id, trashed=False).order_by("-updated_at", "-id")
    return [
        (post_id, _version(revision, updated_at))
        for post_id, revision, updated_at in posts.values_list("id", "revision", "updated_at")
    ]


def read(owner_id: uuid.UUID, post_ids: Sequence[uuid.UUID]) -> list[PostTextData]:
    """Every query takes the version and the text of a post from the same moment, so a post that
    is saved in between is never given out with a version it does not have."""
    found: dict[uuid.UUID, PostTextData] = {}

    def add(row: tuple[Any, ...], blocks: Sequence[tuple[int, str]]) -> None:
        post_id, title, revision, updated_at = row
        found[post_id] = PostTextData(post_id, _version(revision, updated_at), title, tuple(blocks))

    # The places where the current body can be (13.4), without Drive.
    for model in (PostSnapshot, PostReadCache):
        rows = model._default_manager.filter(
            post_id__in=[post_id for post_id in post_ids if post_id not in found],
            post__owner_id=owner_id,
            post__trashed=False,
            revision=F("post__revision"),
        ).values_list("post_id", "post__title", "post__revision", "post__updated_at", "document")
        for *row, document in rows:
            add(tuple(row), text_blocks(document if isinstance(document, Mapping) else {}))
    # A new post has no body yet; and when only Drive has one, there is still its text for the
    # search (without headings).
    others = Post.objects.filter(
        id__in=[post_id for post_id in post_ids if post_id not in found],
        owner_id=owner_id,
        trashed=False,
    ).values_list("id", "title", "revision", "updated_at", "search_text__body_text")
    for *row, text in others:
        add(tuple(row), [(0, text)] if text else [])
    return [found[post_id] for post_id in post_ids if post_id in found]

"""Public A07 contract for other modules (C07-PUBLISH, MODULE_CONTRACTS 17.8 and 19.7).

Other modules import only from here. Publishing and unpublishing are not functions: they are the
``GITHUB_PUBLISH`` / ``GITHUB_UNPUBLISH`` jobs of ``POST /jobs``.
"""

from __future__ import annotations

import uuid

from apps.publish import previews, status
from apps.publish.dto import PublishStatusView, PublishSummaryView


def publish_status(
    owner_id: uuid.UUID, post_id: uuid.UUID, destination_id: uuid.UUID | None = None
) -> PublishStatusView:
    """Database only. NOT_FOUND when the post and its publication records are both unknown."""
    return status.publish_status(owner_id, post_id, destination_id)


def post_publications(owner_id: uuid.UUID, post_id: uuid.UUID) -> list[PublishStatusView]:
    """One status per destination that holds a record of the post (S5 POST_DELETE screen)."""
    return status.post_publications(owner_id, post_id)


def publish_summary(owner_id: uuid.UUID) -> PublishSummaryView:
    """Counts for the active destination and the latest history (A11). No external call."""
    return status.publish_summary(owner_id)


def has_active_publish_job(owner_id: uuid.UUID, post_id: uuid.UUID) -> bool:
    """An active (pending, running, retrying or review-required) ``GITHUB_PUBLISH`` of the post."""
    return status.has_active_publish_job(owner_id, post_id)


def purge_post_previews(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """S5 ``POST_DELETE``: delete the post's stored previews and their Markdown bytes."""
    return previews.purge_post_previews(owner_id, post_id)


__all__ = [
    "PublishStatusView",
    "PublishSummaryView",
    "has_active_publish_job",
    "post_publications",
    "publish_status",
    "publish_summary",
    "purge_post_previews",
]

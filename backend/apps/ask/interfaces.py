"""Public A13 contract for other modules (MODULE_CONTRACTS 22.10)."""

from __future__ import annotations

import uuid

from apps.ask import conversations


def forget_post(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """To be called when a post is deleted for good: nothing of it stays in a conversation.
    Can be repeated. Returns how many answers were changed."""
    return conversations.forget_post(owner_id, post_id)

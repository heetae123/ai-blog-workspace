"""Public A08 contract for other modules (MODULE_CONTRACTS 18.5)."""

from __future__ import annotations

import uuid

from django.db.models import Q

from apps.graph.models import Relation


def delete_post_relations(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """S5 POST_DELETE: remove the relations that have the post as an endpoint. Returns the count."""
    deleted, _ = Relation.objects.filter(
        Q(source_id=post_id) | Q(target_id=post_id), owner_id=owner_id
    ).delete()
    return int(deleted)


def post_relation_count(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """S5 delete confirmation: relations with the post as an endpoint (hidden ones included)."""
    return Relation.objects.filter(
        Q(source_id=post_id) | Q(target_id=post_id), owner_id=owner_id
    ).count()

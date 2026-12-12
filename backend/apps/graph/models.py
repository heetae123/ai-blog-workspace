"""A08 table (MODULE_CONTRACTS 18.1). Post ids are plain UUID columns, not FKs."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

RELATION_TYPES = [
    ("PRE_REQUISITE", "PRE_REQUISITE"),
    ("SUBCONCEPT", "SUBCONCEPT"),
    ("TOOL", "TOOL"),
    ("RELATED", "RELATED"),
]


class Relation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    type = models.CharField(max_length=13, choices=RELATION_TYPES)
    source_id = models.UUIDField()
    target_id = models.UUIDField()
    label = models.CharField(max_length=50, null=True, blank=True)
    note = models.CharField(max_length=500, null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "type", "source_id", "target_id"], name="graph_relation_unique"
            ),
        ]
        indexes = [
            models.Index(fields=["owner", "source_id"], name="graph_rel_source"),
            models.Index(fields=["owner", "target_id"], name="graph_rel_target"),
            models.Index(fields=["owner", "-updated_at", "-id"], name="graph_rel_list"),
        ]

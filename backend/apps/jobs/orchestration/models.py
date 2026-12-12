"""A09-Orchestration tables (19.1): the one-time confirmation of a permanent post delete (19.4).

``app_label = "jobs"``; no FK to another app's model (the post is a plain UUID column)."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class PostDeletionConfirm(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    post_id = models.UUIDField()
    revision = models.PositiveBigIntegerField()
    token_hash = models.CharField(max_length=64, unique=True)  # SHA-256 of the token
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        app_label = "jobs"
        indexes = [models.Index(fields=["owner", "post_id"], name="jobs_pdc_owner_post_idx")]

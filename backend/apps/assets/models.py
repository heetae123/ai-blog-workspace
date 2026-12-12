"""A06 tables (MODULE_CONTRACTS 15.1). Post ids are plain UUID columns, not foreign keys."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

ASSET_KINDS = [("IMAGE", "IMAGE"), ("FILE", "FILE")]
ASSET_STATES = [
    ("PENDING", "PENDING"),
    ("READY", "READY"),
    ("FAILED", "FAILED"),
    ("REVIEW_REQUIRED", "REVIEW_REQUIRED"),
]
REFERENCE_TYPES = [("FILE", "FILE"), ("URL", "URL"), ("DRIVE_FILE", "DRIVE_FILE")]


class Asset(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    title = models.CharField(max_length=255)
    search_norm = models.TextField(default="")
    file_name = models.CharField(max_length=255)
    kind = models.CharField(max_length=5, choices=ASSET_KINDS)
    mime = models.CharField(max_length=100)
    size = models.BigIntegerField()
    sha256 = models.CharField(max_length=64)
    width = models.IntegerField(null=True, blank=True)
    height = models.IntegerField(null=True, blank=True)
    state = models.CharField(max_length=15, choices=ASSET_STATES, default="PENDING")
    drive_file_id = models.CharField(max_length=128, null=True, blank=True)
    drive_file_sha256 = models.CharField(max_length=64, null=True, blank=True)
    drive_verified_at = models.DateTimeField(null=True, blank=True)
    job_id = models.UUIDField(null=True, blank=True)
    upload_enqueued_at = models.DateTimeField(null=True, blank=True)
    upload_auto_attempts = models.IntegerField(default=0)
    trashed = models.BooleanField(default=False)
    trashed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "sha256"], name="assets_asset_owner_sha"),
        ]
        indexes = [
            models.Index(
                fields=["owner", "trashed", "-created_at", "-id"], name="assets_asset_list"
            ),
            models.Index(fields=["state", "trashed"], name="assets_asset_state"),
        ]


class AssetUsage(models.Model):
    asset = models.ForeignKey(Asset, on_delete=models.CASCADE, related_name="usages")
    post_id = models.UUIDField()
    first_revision = models.IntegerField()
    last_revision = models.IntegerField()
    current = models.BooleanField(default=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["asset", "post_id"], name="assets_usage_unique"),
        ]
        indexes = [models.Index(fields=["post_id"], name="assets_usage_post")]


class Reference(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    type = models.CharField(max_length=10, choices=REFERENCE_TYPES)
    title = models.CharField(max_length=300)
    url = models.CharField(max_length=2000, null=True, blank=True)
    url_norm = models.CharField(max_length=2000, null=True, blank=True)
    asset = models.ForeignKey(
        Asset, null=True, blank=True, on_delete=models.PROTECT, related_name="references"
    )
    drive_file_id = models.CharField(max_length=128, null=True, blank=True)
    source = models.CharField(max_length=300, blank=True, default="")
    author = models.CharField(max_length=200, blank=True, default="")
    note = models.CharField(max_length=2000, blank=True, default="")
    text_norm = models.TextField(default="")
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "url_norm"], name="assets_ref_url"),
            models.UniqueConstraint(fields=["owner", "asset"], name="assets_ref_asset"),
            models.UniqueConstraint(fields=["owner", "drive_file_id"], name="assets_ref_drive"),
        ]
        indexes = [models.Index(fields=["owner", "-updated_at", "-id"], name="assets_ref_list")]


class PostReference(models.Model):
    post_id = models.UUIDField()
    reference = models.ForeignKey(Reference, on_delete=models.CASCADE, related_name="links")
    linked_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["post_id", "reference"], name="assets_postref_unique"),
        ]
        indexes = [models.Index(fields=["post_id", "-linked_at"], name="assets_postref_list")]

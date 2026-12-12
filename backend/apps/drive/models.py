"""A05 tables (MODULE_CONTRACTS 14.2). Posts are referenced by UUID columns (13.10); a file
record outlives the post row so a permanent delete can still find what to trash in Drive."""

from __future__ import annotations

from django.conf import settings
from django.db import models
from django.utils import timezone


class DriveRoot(models.Model):
    """One per owner: the app-created root folder. The three folder IDs are reserved before they
    are created, so a lost create response never leaves a duplicate folder (14.5)."""

    class State(models.TextChoices):
        OK = "OK"
        MISSING = "MISSING"
        TRASHED = "TRASHED"
        ACCOUNT_MISMATCH = "ACCOUNT_MISMATCH"

    owner = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    name = models.CharField(max_length=100)
    env = models.CharField(max_length=10)
    root_folder_id = models.CharField(max_length=128)
    posts_folder_id = models.CharField(max_length=128)
    assets_folder_id = models.CharField(max_length=128)
    folders_created = models.BooleanField(default=False)
    state = models.CharField(max_length=20, choices=State.choices, default=State.OK)
    permission_id = models.CharField(max_length=128, blank=True, default="")
    account_label = models.CharField(max_length=254, blank=True, default="")
    last_checked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)


class DrivePostFile(models.Model):
    """One per post: its Drive folders and the single original file (same ID for every update)."""

    class SyncState(models.TextChoices):
        NOT_SYNCED = "NOT_SYNCED"
        SYNCING = "SYNCING"
        SYNCED = "SYNCED"
        FAILED = "FAILED"
        REVIEW_REQUIRED = "REVIEW_REQUIRED"

    post_id = models.UUIDField(unique=True)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    post_folder_id = models.CharField(max_length=128, null=True, blank=True)
    versions_folder_id = models.CharField(max_length=128, null=True, blank=True)
    file_id = models.CharField(max_length=128, null=True, blank=True)
    folders_created = models.BooleanField(default=False)
    file_created = models.BooleanField(default=False)
    file_sha256 = models.CharField(max_length=64, blank=True, default="")
    fingerprint = models.CharField(max_length=256, blank=True, default="")
    head_revision_id = models.CharField(max_length=128, blank=True, default="")
    remote_modified_at = models.DateTimeField(null=True, blank=True)
    synced_revision = models.PositiveBigIntegerField(null=True, blank=True)
    content_hash = models.CharField(max_length=64, blank=True, default="")
    verified_at = models.DateTimeField(null=True, blank=True)
    sync_state = models.CharField(
        max_length=20, choices=SyncState.choices, default=SyncState.NOT_SYNCED
    )
    pending_revision = models.PositiveBigIntegerField(null=True, blank=True)
    last_job_id = models.UUIDField(null=True, blank=True)
    last_error_code = models.CharField(max_length=64, blank=True, default="")
    # What the user was shown when a review was raised (14.7); a decision is applied only when
    # the remote file and the post still match it.
    review_reason = models.CharField(max_length=32, blank=True, default="")
    review_target = models.CharField(max_length=16, blank=True, default="")
    review_fingerprint = models.CharField(max_length=256, blank=True, default="")
    review_local_revision = models.PositiveBigIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        indexes = [models.Index(fields=["owner", "sync_state"], name="drive_pf_owner_state_idx")]


class DriveVersion(models.Model):
    """A preserved version: an immutable copy under ``versions/<revision>.json`` (AUD-08)."""

    post_id = models.UUIDField()
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    revision = models.PositiveBigIntegerField()
    file_id = models.CharField(max_length=128)
    file_sha256 = models.CharField(max_length=64)
    content_hash = models.CharField(max_length=64)
    labels = models.JSONField(default=list)
    note = models.CharField(max_length=200, blank=True, default="")
    title = models.CharField(max_length=250, blank=True, default="")
    size_bytes = models.PositiveBigIntegerField(default=0)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["post_id", "revision"], name="drive_version_unique")
        ]
        indexes = [models.Index(fields=["post_id", "-revision"], name="drive_version_list_idx")]


class DriveJobIntent(models.Model):
    """Inputs of a job that ``JobRequestData`` cannot carry (14.2); keyed by the job's key."""

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    idempotency_key = models.UUIDField()
    kind = models.CharField(max_length=32)
    post_id = models.UUIDField()
    revision = models.PositiveBigIntegerField()
    label = models.CharField(max_length=16, blank=True, default="")
    note = models.CharField(max_length=200, blank=True, default="")
    base_revision = models.PositiveBigIntegerField(null=True, blank=True)
    preserve_current = models.BooleanField(default=True)
    job_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "idempotency_key"], name="drive_intent_owner_key_unique"
            )
        ]


class DriveAssetFile(models.Model):
    """An A06 asset file (``put_verified``): reserved folder and file IDs per logical ID."""

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    logical_id = models.CharField(max_length=400)
    asset_uuid = models.UUIDField()
    folder_id = models.CharField(max_length=128)
    file_id = models.CharField(max_length=128)
    folder_created = models.BooleanField(default=False)
    file_created = models.BooleanField(default=False)
    file_sha256 = models.CharField(max_length=64, blank=True, default="")
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "logical_id"], name="drive_asset_owner_logical_unique"
            )
        ]

"""A07 tables (MODULE_CONTRACTS 17.1). Posts are referenced by UUID columns (13.10): publication
records and history outlive a permanently deleted post (the tombstone of section 4)."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

MODES = [("DIRECT", "DIRECT"), ("PR", "PR")]
STATES = [
    (s, s)
    for s in (
        "NOT_PUBLISHED",
        "PUBLISHING",
        "REVIEW_REQUIRED",
        "FAILED",
        "PR_OPEN",
        "PR_CLOSED",
        "PUBLISHED",
        "UNPUBLISHED",
    )
]
OPERATIONS = [("PUBLISH", "PUBLISH"), ("UNPUBLISH", "UNPUBLISH")]


class PublishDestination(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    gh_owner = models.CharField(max_length=39)
    repo = models.CharField(max_length=100)
    branch = models.CharField(max_length=200)
    posts_dir = models.CharField(max_length=200, blank=True, default="")
    assets_dir = models.CharField(max_length=200)
    mode = models.CharField(max_length=6, choices=MODES)
    profile = models.CharField(max_length=32, default="GITHUB_REPOSITORY_VIEW")
    active = models.BooleanField(default=True)
    private = models.BooleanField(null=True, blank=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                "owner",
                Lower("gh_owner"),
                Lower("repo"),
                "branch",
                "posts_dir",
                "assets_dir",
                name="publish_destination_tuple_unique",
            ),
            models.UniqueConstraint(
                fields=["owner"],
                condition=models.Q(active=True),
                name="publish_destination_one_active",
            ),
        ]


class PublishPreview(models.Model):
    """The stored preview of 17.4. ``markdown_bytes`` is exactly what a job will write."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    post_id = models.UUIDField()
    destination = models.ForeignKey(
        PublishDestination, on_delete=models.PROTECT, related_name="previews"
    )
    revision = models.PositiveBigIntegerField()
    content_hash = models.CharField(max_length=64)
    mode = models.CharField(max_length=6, choices=MODES)
    action = models.CharField(max_length=10)
    path = models.CharField(max_length=512)
    file_url = models.CharField(max_length=2048)
    markdown_bytes = models.BinaryField(null=True, blank=True)
    files = models.JSONField(default=list)
    asset_ids = models.JSONField(default=list)
    warnings = models.JSONField(default=list)
    issues = models.JSONField(default=list)
    blocked = models.BooleanField(default=False)
    base_commit_sha = models.CharField(max_length=40)
    preview_hash = models.CharField(max_length=64)
    converter_version = models.CharField(max_length=64)
    created_at = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField()
    job_id = models.UUIDField(null=True, blank=True)

    class Meta:
        indexes = [
            models.Index(fields=["owner", "post_id", "preview_hash"], name="publish_prev_lookup"),
            models.Index(fields=["expires_at"], name="publish_prev_expiry"),
        ]


class Publication(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    post_id = models.UUIDField()
    destination = models.ForeignKey(
        PublishDestination, on_delete=models.PROTECT, related_name="publications"
    )
    path = models.CharField(max_length=512, blank=True, default="")
    state = models.CharField(max_length=16, choices=STATES, default="NOT_PUBLISHED")
    prev_state = models.CharField(max_length=16, blank=True, default="")
    prev_operation = models.CharField(max_length=9, blank=True, default="")
    operation = models.CharField(max_length=9, choices=OPERATIONS, null=True, blank=True)
    mode = models.CharField(max_length=6, choices=MODES, default="DIRECT")
    revision = models.PositiveBigIntegerField(null=True, blank=True)
    published_revision = models.PositiveBigIntegerField(null=True, blank=True)
    content_hash = models.CharField(max_length=64, blank=True, default="")
    blob_sha = models.CharField(max_length=40, blank=True, default="")
    commit_sha = models.CharField(max_length=40, blank=True, default="")
    assets = models.JSONField(default=list)
    pending_files = models.JSONField(default=list)
    pr_number = models.PositiveIntegerField(null=True, blank=True)
    pr_branch = models.CharField(max_length=300, blank=True, default="")
    pr_state = models.CharField(max_length=6, blank=True, default="")
    remote_state = models.CharField(max_length=8, default="UNKNOWN")
    last_checked_at = models.DateTimeField(null=True, blank=True)
    last_job_id = models.UUIDField(null=True, blank=True)
    pending_preview_id = models.UUIDField(null=True, blank=True)
    review_remote_blob = models.CharField(max_length=41, blank=True, default="")
    version_preserved = models.BooleanField(null=True, blank=True)
    title = models.CharField(max_length=250, blank=True, default="")
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["post_id", "destination"], name="publish_publication_unique"
            )
        ]
        indexes = [models.Index(fields=["owner", "post_id"], name="publish_pub_owner_post")]


class PublishEvent(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    post_id = models.UUIDField()
    title = models.CharField(max_length=250, blank=True, default="")
    destination = models.ForeignKey(
        PublishDestination, on_delete=models.PROTECT, related_name="events"
    )
    destination_label = models.CharField(max_length=300)
    operation = models.CharField(max_length=9, choices=OPERATIONS)
    mode = models.CharField(max_length=6, choices=MODES)
    outcome = models.CharField(max_length=20)
    revision = models.PositiveBigIntegerField(null=True, blank=True)
    path = models.CharField(max_length=512)
    commit_sha = models.CharField(max_length=40, blank=True, default="")
    pr_number = models.PositiveIntegerField(null=True, blank=True)
    job_id = models.UUIDField(null=True, blank=True)
    error_code = models.CharField(max_length=64, blank=True, default="")
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        indexes = [models.Index(fields=["owner", "-created_at", "-id"], name="publish_event_list")]

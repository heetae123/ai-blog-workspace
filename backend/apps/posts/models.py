"""A03 tables (MODULE_CONTRACTS 13.1). Every row carries ``owner``; every query filters by it."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

EDITING_STATES = [("DRAFT", "DRAFT"), ("ACTIVE", "ACTIVE")]


class Category(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    name = models.CharField(max_length=100)
    name_norm = models.CharField(max_length=400)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="children"
    )
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "name_norm"],
                condition=models.Q(parent__isnull=True),
                name="posts_category_root_name_unique",
            ),
            models.UniqueConstraint(
                fields=["owner", "parent", "name_norm"],
                condition=models.Q(parent__isnull=False),
                name="posts_category_child_name_unique",
            ),
        ]
        indexes = [models.Index(fields=["owner", "name_norm", "id"], name="posts_cat_list")]


class Tag(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    name = models.CharField(max_length=100)
    name_norm = models.CharField(max_length=400)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "name_norm"], name="posts_tag_name_unique")
        ]
        indexes = [models.Index(fields=["owner", "name_norm", "id"], name="posts_tag_list")]


class Post(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    title = models.CharField(max_length=250, blank=True, default="")
    title_norm = models.CharField(max_length=1000, blank=True, default="")
    slug = models.CharField(max_length=80)
    category = models.ForeignKey(
        Category, null=True, blank=True, on_delete=models.SET_NULL, related_name="posts"
    )
    revision = models.PositiveBigIntegerField(default=0)
    content_hash = models.CharField(max_length=64)
    synced_revision = models.PositiveBigIntegerField(null=True, blank=True)
    published_revision = models.PositiveBigIntegerField(null=True, blank=True)
    editing_state = models.CharField(max_length=6, choices=EDITING_STATES, default="DRAFT")
    favorite = models.BooleanField(default=False)
    archived = models.BooleanField(default=False)
    trashed = models.BooleanField(default=False)
    trashed_at = models.DateTimeField(null=True, blank=True)
    # S5 (19.7): the POST_DELETE job that marked this trashed post "deletion in progress".
    # Internal column; never part of the Post schema.
    purge_job_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    # Drive sync scheduling (13.5)
    sync_dirty_since = models.DateTimeField(null=True, blank=True)
    sync_enqueued_revision = models.PositiveBigIntegerField(null=True, blank=True)
    sync_enqueued_at = models.DateTimeField(null=True, blank=True)
    sync_auto_attempts = models.PositiveSmallIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(Lower("slug"), "owner", name="posts_post_slug_unique"),
            models.CheckConstraint(
                condition=models.Q(synced_revision__isnull=True)
                | models.Q(synced_revision__lte=models.F("revision")),
                name="posts_post_synced_le_revision",
            ),
        ]
        indexes = [
            models.Index(fields=["owner", "trashed", "-updated_at", "-id"], name="posts_post_upd"),
            models.Index(fields=["owner", "-created_at", "-id"], name="posts_post_cre"),
            models.Index(fields=["owner", "title_norm", "id"], name="posts_post_title"),
            models.Index(fields=["sync_dirty_since"], name="posts_post_dirty"),
        ]


class PostTag(models.Model):
    post = models.ForeignKey(Post, on_delete=models.CASCADE, related_name="post_tags")
    tag = models.ForeignKey(Tag, on_delete=models.CASCADE, related_name="post_tags")

    class Meta:
        constraints = [models.UniqueConstraint(fields=["post", "tag"], name="posts_posttag_unique")]


class PostSnapshot(models.Model):
    """A body not yet verified in Drive (13.4). One row per kept revision."""

    post = models.ForeignKey(Post, on_delete=models.CASCADE, related_name="snapshots")
    revision = models.PositiveBigIntegerField()
    content_hash = models.CharField(max_length=64)
    converter_version = models.CharField(max_length=64)
    document = models.JSONField()
    meta = models.JSONField()
    saved_at = models.DateTimeField()
    pinned = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["post", "revision"], name="posts_snapshot_unique")
        ]


class PostReadCache(models.Model):
    """The last Drive-verified body of a post (AUD-09). Not an authority over Drive."""

    post = models.OneToOneField(Post, primary_key=True, on_delete=models.CASCADE, related_name="+")
    revision = models.PositiveBigIntegerField()
    content_hash = models.CharField(max_length=64)
    converter_version = models.CharField(max_length=64)
    document = models.JSONField()
    meta = models.JSONField()
    external_ref = models.JSONField()  # {"file_id": ..., "file_sha256": ...}
    saved_at = models.DateTimeField()
    verified_at = models.DateTimeField()


class PostSearchText(models.Model):
    """Plain text of the current body for search. Protected like the body; never logged."""

    post = models.OneToOneField(
        Post, primary_key=True, on_delete=models.CASCADE, related_name="search_text"
    )
    body_text = models.TextField(blank=True, default="")
    body_norm = models.TextField(blank=True, default="")


class IdempotencyRecord(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    key = models.UUIDField()
    operation = models.CharField(max_length=64)
    request_hash = models.CharField(max_length=64)
    response_status = models.PositiveSmallIntegerField()
    response_body = models.JSONField(null=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "key"], name="posts_idempotency_unique")
        ]
        indexes = [models.Index(fields=["created_at"], name="posts_idem_created")]

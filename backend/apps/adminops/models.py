"""A11 tables (MODULE_CONTRACTS 20.1): EventLog, Notification, BackupRecord."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")
PROCESSES = ("backend", "worker", "sync_scheduler", "asset_scheduler", "command")
NOTIFICATION_KINDS = ("JOB_FAILED", "JOB_REVIEW", "JOB_DONE", "BACKUP", "SYSTEM")
SEVERITIES = ("INFO", "WARNING", "ERROR")


class EventLog(models.Model):
    """One stored log record (``EVENT``) or administrative audit record (``AUDIT``)."""

    class Kind(models.TextChoices):
        EVENT = "EVENT", "EVENT"
        AUDIT = "AUDIT", "AUDIT"

    kind = models.CharField(max_length=5, choices=Kind.choices, default=Kind.EVENT)
    timestamp = models.DateTimeField(default=timezone.now)
    level = models.CharField(max_length=8, choices=[(v, v) for v in LEVELS])
    level_no = models.PositiveSmallIntegerField()
    module = models.CharField(max_length=100)
    process = models.CharField(max_length=20, choices=[(v, v) for v in PROCESSES])
    action = models.CharField(max_length=100, blank=True, default="")
    message = models.CharField(max_length=2000, blank=True, default="")
    trace_id = models.CharField(max_length=64, null=True, blank=True)
    job_id = models.UUIDField(null=True, blank=True)
    post_id = models.UUIDField(null=True, blank=True)
    actor_id = models.UUIDField(null=True, blank=True)
    error_code = models.CharField(max_length=100, null=True, blank=True)
    duration_ms = models.PositiveIntegerField(null=True, blank=True)
    retry_count = models.PositiveIntegerField(null=True, blank=True)
    status = models.PositiveSmallIntegerField(null=True, blank=True)
    details = models.JSONField(null=True, blank=True)

    class Meta:
        indexes = [
            models.Index(fields=["-timestamp", "-id"], name="adminops_log_time_idx"),
            models.Index(fields=["trace_id"], name="adminops_log_trace_idx"),
            models.Index(fields=["job_id"], name="adminops_log_job_idx"),
            models.Index(fields=["kind", "-timestamp"], name="adminops_log_kind_idx"),
        ]


class Notification(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=12, choices=[(v, v) for v in NOTIFICATION_KINDS])
    severity = models.CharField(max_length=8, choices=[(v, v) for v in SEVERITIES])
    title = models.CharField(max_length=120)
    message = models.CharField(max_length=1000, blank=True, default="")
    target = models.CharField(max_length=512, null=True, blank=True)
    job_id = models.UUIDField(null=True, blank=True)
    dedupe_key = models.CharField(max_length=200, null=True, blank=True)
    read_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "dedupe_key"],
                condition=models.Q(dedupe_key__isnull=False),
                name="adminops_notification_dedupe_unique",
            ),
        ]
        indexes = [
            models.Index(fields=["owner", "-created_at", "-id"], name="adminops_notif_list_idx"),
            models.Index(fields=["owner", "read_at"], name="adminops_notif_read_idx"),
        ]


class BackupRecord(models.Model):
    """One backup run recorded from its manifest (``manage.py record_backup``)."""

    id = models.CharField(max_length=64, primary_key=True)  # = backup_id
    environment = models.CharField(max_length=8)
    state = models.CharField(max_length=8)
    started_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)
    app_version = models.CharField(max_length=64)
    git_commit = models.CharField(max_length=40, null=True, blank=True)
    db_dump_bytes = models.BigIntegerField(null=True, blank=True)
    data_archive_bytes = models.BigIntegerField(null=True, blank=True)
    data_file_count = models.BigIntegerField(null=True, blank=True)
    encrypted = models.BooleanField(default=False)
    location_label = models.CharField(max_length=64)
    error_code = models.CharField(max_length=100, null=True, blank=True)
    restore_state = models.CharField(max_length=10, default="NOT_TESTED")
    restore_tested_at = models.DateTimeField(null=True, blank=True)
    restore_target_environment = models.CharField(max_length=8, null=True, blank=True)
    manifest = models.JSONField()  # original manifest, <= 64 KiB
    recorded_at = models.DateTimeField(default=timezone.now)

    class Meta:
        indexes = [models.Index(fields=["-started_at", "-id"], name="adminops_backup_time_idx")]

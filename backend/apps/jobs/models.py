import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.jobs import states
from apps.jobs.interfaces import JOB_KINDS

_KIND_CHOICES = [(k, k) for k in JOB_KINDS]
_STATE_CHOICES = [(s, s) for s in states.ALL_STATES]


class Job(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=32, choices=_KIND_CHOICES)
    state = models.CharField(max_length=20, choices=_STATE_CHOICES, default=states.PENDING)

    # Normalised request (without idempotency_key) and its SHA-256 for replay detection.
    request = models.JSONField(default=dict)
    request_hash = models.CharField(max_length=64)
    idempotency_key = models.UUIDField()
    dedupe_key = models.CharField(max_length=255, null=True, blank=True)
    concurrency_key = models.CharField(max_length=255, null=True, blank=True)
    # Denormalised from the request for filtering and the Job response.
    post_id = models.UUIDField(null=True, blank=True)
    asset_id = models.UUIDField(null=True, blank=True)
    revision = models.PositiveBigIntegerField(null=True, blank=True)
    destination_id = models.CharField(max_length=255, null=True, blank=True)

    attempt = models.PositiveIntegerField(default=0)
    max_attempts = models.PositiveIntegerField(default=5)
    step = models.CharField(max_length=64, blank=True, default="")
    error = models.JSONField(null=True, blank=True)
    review = models.JSONField(null=True, blank=True)
    resolution = models.JSONField(null=True, blank=True)
    resolve_key = models.UUIDField(null=True, blank=True)
    resolve_hash = models.CharField(max_length=64, blank=True, default="")
    result_summary = models.JSONField(null=True, blank=True)
    cancel_requested = models.BooleanField(default=False)

    lease_token = models.UUIDField(null=True, blank=True)
    lease_until = models.DateTimeField(null=True, blank=True)
    worker_id = models.CharField(max_length=64, blank=True, default="")
    next_attempt_at = models.DateTimeField(null=True, blank=True)

    trace_id = models.CharField(max_length=64, blank=True, default="")
    created_at = models.DateTimeField(default=timezone.now)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "idempotency_key"], name="jobs_job_owner_idem_unique"
            ),
            models.UniqueConstraint(
                fields=["owner", "dedupe_key"],
                condition=models.Q(dedupe_key__isnull=False)
                & models.Q(state__in=list(states.ACTIVE_STATES)),
                name="jobs_job_active_dedupe_unique",
            ),
            models.CheckConstraint(
                condition=models.Q(state__in=list(states.ALL_STATES)), name="jobs_job_state_valid"
            ),
            models.CheckConstraint(
                condition=models.Q(kind__in=list(JOB_KINDS)), name="jobs_job_kind_valid"
            ),
        ]
        indexes = [
            models.Index(fields=["state", "next_attempt_at"], name="jobs_job_claim_idx"),
            models.Index(fields=["concurrency_key", "state"], name="jobs_job_ckey_idx"),
            models.Index(fields=["owner", "-created_at", "-id"], name="jobs_job_owner_list_idx"),
            models.Index(fields=["state", "lease_until"], name="jobs_job_lease_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.kind}:{self.id}:{self.state}"


class JobStep(models.Model):
    """Checkpoint of a finished step. ``result_ref`` stays server-side."""

    job = models.ForeignKey(Job, on_delete=models.CASCADE, related_name="step_records")
    name = models.CharField(max_length=64)
    state = models.CharField(max_length=10, default="DONE")
    attempt = models.PositiveIntegerField(default=1)
    result_ref = models.JSONField(default=dict)
    finished_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["job", "name"], name="jobs_step_job_name_unique"),
            models.CheckConstraint(
                condition=models.Q(state__in=["DONE", "FAILED"]), name="jobs_step_state_valid"
            ),
        ]


class ProcessHeartbeat(models.Model):
    """Liveness of one worker/scheduler instance (MODULE_CONTRACTS 19.7)."""

    process = models.CharField(max_length=20)
    instance = models.CharField(max_length=128)
    started_at = models.DateTimeField(default=timezone.now)
    last_beat_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["process", "instance"], name="jobs_heartbeat_process_instance_unique"
            ),
            models.CheckConstraint(
                condition=models.Q(process__in=["worker", "sync_scheduler", "asset_scheduler"]),
                name="jobs_heartbeat_process_valid",
            ),
        ]


class PeriodicRun(models.Model):
    """Last run of a ``register_periodic`` task; claimed with a conditional UPDATE."""

    name = models.CharField(max_length=100, unique=True)
    last_run_at = models.DateTimeField()

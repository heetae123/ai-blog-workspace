"""Worker loop (MODULE_CONTRACTS 10.4): claim -> run handler -> finish, with lease heartbeat."""

from __future__ import annotations

import json
import logging
import os
import re
import socket
import threading
import time
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.db import Error as DatabaseError
from django.db import close_old_connections, connection, transaction

from apps.jobs import clock, engine, heartbeat, retry, services, states
from apps.jobs.errors import error_dict
from apps.jobs.interfaces import (
    MAX_JSON_BYTES,
    Done,
    JobCancelled,
    JobHandler,
    JobRequestData,
    JsonValue,
    LeaseLost,
    NeedsReview,
    Resolution,
    get_registration,
    registered_kinds,
)
from apps.jobs.models import Job, JobStep
from shared.errors import AppError, ErrorCode
from shared.trace import trace_id as trace_var

logger = logging.getLogger("apps.jobs.worker")

_STEP_NAME = re.compile(r"^[a-z][a-z0-9_]{0,63}$")

DEFAULT_MAX_RUNTIME_SECONDS = 900


def max_runtime_for(max_runtime_seconds: int | None) -> int:
    """Per-kind cap (registration) or the ``AIBW_JOB_MAX_RUNTIME_SECONDS`` default (900 s)."""
    if max_runtime_seconds is not None:
        return max_runtime_seconds
    return int(getattr(settings, "AIBW_JOB_MAX_RUNTIME_SECONDS", DEFAULT_MAX_RUNTIME_SECONDS))


@dataclass
class WorkerConfig:
    poll_interval: float = 1.0
    lease_seconds: int = 60
    heartbeat_seconds: float = 15.0
    shutdown_grace: float = 30.0
    purge_interval: float = 86400.0
    beat_seconds: float = heartbeat.BEAT_SECONDS


class _Flags:
    """Shared between the worker, the heartbeat thread and the handler's context."""

    def __init__(self) -> None:
        self.lease_lost = threading.Event()
        self.abandoned = threading.Event()
        self.timed_out = threading.Event()  # max run time passed: stop extending the lease


class JobRunContext:
    """Concrete ``JobContext``: every write is checked against this run's lease token."""

    def __init__(self, job: Job, flags: _Flags) -> None:
        self.job_id: uuid.UUID = job.id
        self.owner_id: uuid.UUID = job.owner_id
        self.request: JobRequestData = services.request_from_job(job)
        self.attempt: int = job.attempt
        self.trace_id: str = job.trace_id
        self.resolution: Resolution | None = _resolution_from(job.resolution)
        self._lease_token = job.lease_token
        self._flags = flags

    def _guard(self) -> None:
        if self._flags.lease_lost.is_set() or self._flags.abandoned.is_set():
            raise LeaseLost(str(self.job_id))

    def _owned(self) -> Any:
        return Job.objects.filter(
            id=self.job_id, lease_token=self._lease_token, state=states.RUNNING
        )

    def completed(self, step: str) -> Mapping[str, JsonValue] | None:
        row = JobStep.objects.filter(job_id=self.job_id, name=step, state="DONE").first()
        return dict(row.result_ref) if row else None

    def checkpoint(self, step: str, result_ref: Mapping[str, JsonValue]) -> None:
        self._guard()
        if not _STEP_NAME.fullmatch(step):
            raise ValueError(f"invalid step name: {step!r}")
        if len(json.dumps(result_ref, default=str).encode("utf-8")) > MAX_JSON_BYTES:
            raise ValueError("checkpoint result_ref exceeds 8 KiB")
        now = clock.now()
        with transaction.atomic():
            if not self._owned().update(step=step, updated_at=now):
                raise LeaseLost(str(self.job_id))
            JobStep.objects.update_or_create(
                job_id=self.job_id,
                name=step,
                defaults={
                    "state": "DONE",
                    "attempt": self.attempt,
                    "result_ref": dict(result_ref),
                    "finished_at": now,
                },
            )

    def set_step(self, step: str) -> None:
        self._guard()
        if not _STEP_NAME.fullmatch(step):
            raise ValueError(f"invalid step name: {step!r}")
        if not self._owned().update(step=step, updated_at=clock.now()):
            raise LeaseLost(str(self.job_id))

    def check_cancelled(self) -> None:
        self._guard()
        requested = self._owned().values_list("cancel_requested", flat=True).first()
        if requested is None:
            raise LeaseLost(str(self.job_id))
        if requested:
            raise JobCancelled(str(self.job_id))


def _resolution_from(raw: Mapping[str, Any] | None) -> Resolution | None:
    if not raw:
        return None
    from datetime import datetime

    return Resolution(
        decision=raw["decision"],
        resolved_by=uuid.UUID(raw["resolved_by"]),
        resolved_at=datetime.fromisoformat(raw["resolved_at"]),
    )


class _Heartbeat(threading.Thread):
    """Extends ``lease_until`` while the handler runs; flags the run when the lease is gone."""

    def __init__(self, job: Job, config: WorkerConfig, flags: _Flags) -> None:
        super().__init__(daemon=True, name=f"job-heartbeat-{job.id}")
        self._job_id = job.id
        self._token = job.lease_token
        self._config = config
        self._flags = flags
        self._stop_event = threading.Event()

    def stop(self) -> None:
        self._stop_event.set()
        self.join(timeout=5)

    def run(self) -> None:
        try:
            while not self._stop_event.wait(self._config.heartbeat_seconds):
                if self._flags.timed_out.is_set():
                    return  # lease is left to expire (10.4, S1 review)
                now = clock.now()
                try:
                    extended = Job.objects.filter(
                        id=self._job_id, lease_token=self._token, state=states.RUNNING
                    ).update(
                        lease_until=now + timedelta(seconds=self._config.lease_seconds),
                        updated_at=now,
                    )
                except DatabaseError:
                    logger.warning("heartbeat_db_error", extra={"job_id": str(self._job_id)})
                    continue
                if not extended:
                    self._flags.lease_lost.set()
                    return
        finally:
            connection.close()


@dataclass
class _Outcome:
    result: Done | NeedsReview | None = None
    exc: BaseException | None = None
    finished: threading.Event = field(default_factory=threading.Event)


class Worker:
    def __init__(self, config: WorkerConfig | None = None, worker_id: str | None = None) -> None:
        self.config = config or WorkerConfig()
        self.worker_id = worker_id or f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:6]}"
        self._stop = threading.Event()
        self._last_purge: float | None = None

    # --- control ---
    def request_stop(self) -> None:
        self._stop.set()

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    # --- one iteration ---
    def run_one(self) -> bool:
        """Recover stale leases, then claim and run at most one job. True when a job ran."""
        engine.recover_expired()
        job = engine.claim_next(self.worker_id, registered_kinds(), self.config.lease_seconds)
        if job is None:
            services.run_due_periodic()  # between jobs, one task at a time (19.7)
            return False
        self.execute(job)
        services.run_due_periodic()
        return True

    def run(self, *, once: bool = False, max_jobs: int | None = None) -> int:
        """Main loop. ``once`` drains what is runnable now and returns; ``max_jobs`` stops after N
        executed jobs. Returns the number of jobs executed."""
        processed = 0
        logger.info("worker_started", extra={"action": "worker_started"})
        beater = self._start_beat(once)
        try:
            return self._loop(once, max_jobs, processed)
        finally:
            if beater is not None:
                beater.stop()
            logger.info("worker_stopped", extra={"action": "worker_stopped"})

    def _start_beat(self, once: bool) -> heartbeat.BeatThread | None:
        """Heartbeat every 15 s on its own thread (also while a long handler runs, 19.7)."""
        instance = heartbeat.default_instance()
        try:
            heartbeat.beat("worker", instance)
        except DatabaseError:
            logger.warning("heartbeat_failed", extra={"action": "heartbeat_failed"})
        if once:
            return None
        thread = heartbeat.BeatThread("worker", instance, self.config.beat_seconds)
        thread.start()
        return thread

    def _loop(self, once: bool, max_jobs: int | None, processed: int) -> int:
        while not self._stop.is_set():
            try:
                self._maybe_purge()
                ran = self.run_one()
            except Exception:  # DB errors and anything unexpected: never end the process
                logger.exception("worker_db_error", extra={"action": "worker_db_error"})
                connection.close()
                if once or self._stop.wait(self.config.poll_interval):
                    break
                continue
            if ran:
                processed += 1
                if max_jobs is not None and processed >= max_jobs:
                    break
                continue
            if once or self._stop.wait(self.config.poll_interval):
                break
            close_old_connections()
        return processed

    def _maybe_purge(self) -> None:
        mono = time.monotonic()
        if self._last_purge is not None and mono - self._last_purge < self.config.purge_interval:
            return
        self._last_purge = mono
        deleted = services.purge_expired()
        heartbeat.purge_stale()
        if deleted:
            logger.info("jobs_purged", extra={"action": "jobs_purged", "retry_count": deleted})

    # --- execution ---
    def execute(self, job: Job) -> str:
        """Run the handler of a claimed job and apply its outcome. Returns an outcome label."""
        token = trace_var.set(job.trace_id or None)
        try:
            try:
                return self._execute(job)
            except Exception:
                # One job must never take the worker down: log, fail the job (10.3), carry on.
                logger.exception(
                    "job_unexpected_exception",
                    extra={"action": "job_exception", "job_id": str(job.id)},
                )
                return self._fail_internal(job)
        finally:
            trace_var.reset(token)

    def _fail_internal(self, job: Job) -> str:
        try:
            decide = engine.decide_error(engine.internal_error(job.trace_id), False)
            finished = engine.finish_running(job.id, job.lease_token, decide)
        except Exception:
            logger.exception(
                "job_fail_internal_failed", extra={"action": "job_exception", "job_id": str(job.id)}
            )
            return "crashed"  # lease expires; recovery path handles it
        return "error" if finished is not None else "lease_lost"

    def _execute(self, job: Job) -> str:
        reg = get_registration(job.kind)
        if reg is None:  # kinds are filtered at claim time; only a race with unregister gets here
            logger.error("handler_missing", extra={"action": "handler_missing"})
            return "no_handler"
        if not job.owner.is_active:
            # Policy (S1 review L-6): a disabled user's queued work must not run or get tokens.
            logger.warning(
                "job_owner_inactive", extra={"action": "job_owner_inactive", "job_id": str(job.id)}
            )
            code = ErrorCode.PERMISSION_DENIED
            error = error_dict(code.name, code.default_message, False, job.trace_id)
            engine.finish_running(job.id, job.lease_token, engine.decide_error(error, False))
            return "owner_inactive"
        flags = _Flags()
        ctx = JobRunContext(job, flags)
        started = clock.now()
        heartbeat = _Heartbeat(job, self.config, flags)
        heartbeat.start()
        outcome = _Outcome()
        thread = threading.Thread(
            target=self._call_handler,
            args=(reg.handler, ctx, outcome, job.trace_id),
            daemon=True,
            name=f"job-run-{job.id}",
        )
        thread.start()
        deadline: float | None = None
        max_runtime = timedelta(seconds=max_runtime_for(reg.max_runtime_seconds))
        while not outcome.finished.wait(0.05):
            if clock.now() - started > max_runtime:
                return self._time_out(job, flags, heartbeat)
            if self._stop.is_set():
                deadline = deadline or time.monotonic() + self.config.shutdown_grace
                if time.monotonic() > deadline:
                    flags.abandoned.set()
                    heartbeat.stop()
                    logger.warning(
                        "job_abandoned_on_shutdown",
                        extra={"action": "job_abandoned", "job_id": str(job.id)},
                    )
                    return "abandoned"
        heartbeat.stop()
        exc = outcome.exc
        if exc is not None and not isinstance(exc, Exception):
            # Process-level failure inside the handler: leave the lease to expire (recovery path).
            logger.error(
                "job_handler_crashed",
                extra={"action": "job_crashed", "job_id": str(job.id)},
            )
            return "crashed"
        if flags.lease_lost.is_set() or isinstance(exc, LeaseLost):
            logger.warning(
                "job_result_discarded",
                extra={"action": "job_lease_lost", "job_id": str(job.id)},
            )
            return "lease_lost"
        return self._finish(job, outcome)

    def _time_out(self, job: Job, flags: _Flags, heartbeat: _Heartbeat) -> str:
        """Max run time passed: stop heartbeating, expire the lease, let 10.3 lease-expiry rules
        (retry -> OUTCOME_UNKNOWN review) decide. The stuck handler thread is abandoned."""
        flags.timed_out.set()
        flags.abandoned.set()
        heartbeat.stop()
        now = clock.now()
        Job.objects.filter(id=job.id, lease_token=job.lease_token, state=states.RUNNING).update(
            lease_until=now - timedelta(seconds=1), updated_at=now
        )
        logger.error(
            "job_max_runtime_exceeded",
            extra={"action": "job_timeout", "job_id": str(job.id)},
        )
        engine.recover_expired()
        return "timeout"

    @staticmethod
    def _call_handler(
        handler: JobHandler, ctx: JobRunContext, outcome: _Outcome, trace: str
    ) -> None:
        token = trace_var.set(trace or None)
        try:
            outcome.result = handler(ctx)
        except BaseException as exc:  # noqa: BLE001 - classified by the caller
            outcome.exc = exc
        finally:
            trace_var.reset(token)
            connection.close()
            outcome.finished.set()

    def _finish(self, job: Job, outcome: _Outcome) -> str:
        exc = outcome.exc
        trace = job.trace_id
        decide: engine.Decide
        label: str
        if isinstance(exc, JobCancelled):
            decide, label = engine.decide_cancelled(), "cancelled"
        elif isinstance(exc, AppError):
            error = engine.error_from_app_error(exc, trace)
            decide = engine.decide_error(
                error, exc.retryable, retry.retry_after_seconds(exc.details)
            )
            label = "error"
        elif exc is not None:
            logger.error(
                "job_handler_exception",
                exc_info=exc,
                extra={"action": "job_exception", "job_id": str(job.id)},
            )
            decide, label = engine.decide_error(engine.internal_error(trace), False), "error"
        else:
            decide, label = self._decide_result(job, outcome.result)
        finished = engine.finish_running(job.id, job.lease_token, decide)
        return label if finished is not None else "lease_lost"

    def _decide_result(
        self, job: Job, result: Done | NeedsReview | None
    ) -> tuple[engine.Decide, str]:
        trace = job.trace_id
        try:
            if isinstance(result, Done):
                return engine.decide_success(engine.json_safe(dict(result.summary))), "success"
            if isinstance(result, NeedsReview):
                engine.validate_review(result)
                review = engine.new_review(
                    result.reason, result.options, result.message, result.details, clock.now()
                )
                return engine.decide_review(review), "review"
            raise ValueError(f"handler returned {type(result).__name__}, expected Done|NeedsReview")
        except ValueError:
            logger.exception(
                "job_handler_bad_result", extra={"action": "job_bad_result", "job_id": str(job.id)}
            )
            return engine.decide_error(engine.internal_error(trace), False), "error"

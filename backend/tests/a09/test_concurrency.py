"""A09-R02: lease, heartbeat, recovery, contention, duplicate prevention, ordering."""

from __future__ import annotations

import threading
import time
import uuid
from typing import Any

import pytest
from django.core.management import call_command
from django.db import connection

from apps.jobs import engine, interfaces
from apps.jobs.interfaces import Done, JobContext, JobHandler, NeedsReview
from apps.jobs.models import Job, JobStep
from tests.a09.support import (
    FakeClock,
    Gate,
    WorkerKilled,
    app_error,
    asset_request,
    drive_request,
    enqueue,
    make_worker,
    register,
    row,
    run_in_thread,
    run_once,
)

pytestmark = pytest.mark.django_db(transaction=True)


def _blocking(gate: Gate) -> JobHandler:
    def handler(ctx: JobContext) -> Done:
        gate.block()
        return Done()

    return handler


def test_a09_r02_dead_worker_lease_expiry_resumes_from_checkpoint(
    user: Any, fake_clock: FakeClock, no_jitter: None
) -> None:
    """A09-R02/R05: worker dies after step one; lease expires; worker 2 resumes at step two."""
    ran: list[tuple[int, str]] = []

    def handler(ctx: JobContext) -> Done:
        if ctx.completed("step_one") is None:
            ran.append((ctx.attempt, "step_one"))
            ctx.checkpoint("step_one", {"external_id": "x-1"})
        if ctx.attempt == 1:
            raise WorkerKilled  # kill -9: nothing is recorded, the lease stays
        ran.append((ctx.attempt, "step_two"))
        ctx.checkpoint("step_two", {"done": True})
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()  # worker 1 "dies"
    stuck = row(job.id)
    assert stuck.state == "RUNNING" and stuck.lease_token is not None

    worker2 = make_worker()
    assert worker2.run(once=True) == 0  # lease still valid: nothing to take over
    assert row(job.id).state == "RUNNING"

    fake_clock.advance(61)  # simulate the dead worker's lease running out
    assert worker2.run(once=True) == 0  # recovery -> RETRYING, backoff not elapsed
    recovered = row(job.id)
    assert recovered.state == "RETRYING" and recovered.lease_token is None
    assert recovered.error and recovered.error["code"] == "A09_LEASE_EXPIRED"
    assert recovered.error["retryable"] is True

    fake_clock.advance(3)
    assert worker2.run(once=True) == 1
    final = row(job.id)
    assert final.state == "SUCCESS" and final.attempt == 2
    assert ran == [(1, "step_one"), (2, "step_two")]  # step one not repeated
    assert sorted(s.name for s in final.step_records.all()) == ["step_one", "step_two"]


def test_a09_r02_lease_expiry_on_last_attempt_needs_review(
    user: Any, fake_clock: FakeClock, api: Any
) -> None:
    """A09-R02: lease expiry at attempt == max_attempts -> REVIEW_REQUIRED OUTCOME_UNKNOWN."""

    def handler(ctx: JobContext) -> Done:
        if ctx.resolution is None:
            raise WorkerKilled
        return Done()

    register("DRIVE_SYNC", handler, max_attempts=1)
    job = enqueue(user, drive_request())
    run_once()
    fake_clock.advance(61)
    run_once()
    waiting = row(job.id)
    assert waiting.state == "REVIEW_REQUIRED"
    assert waiting.review is not None
    assert waiting.review["reason"] == "OUTCOME_UNKNOWN"
    assert waiting.review["options"] == ["RETRY", "ABORT"]
    assert waiting.error and waiting.error["code"] == "A09_LEASE_EXPIRED"

    resp = api.post(
        f"/api/v1/jobs/{job.id}/resolve",
        data={
            "decision": "RETRY",
            "review_token": waiting.review["token"],
            "idempotency_key": str(uuid.uuid4()),
        },
        content_type="application/json",
    )
    assert resp.status_code == 202
    run_once()
    assert row(job.id).state == "SUCCESS"


def test_a09_r02_lease_expiry_with_cancel_requested_cancels(
    user: Any, fake_clock: FakeClock, api: Any
) -> None:
    """A09-R02: a job whose worker died after a cancel request ends CANCELLED, not retried."""

    def handler(ctx: JobContext) -> Done:
        raise WorkerKilled

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    api.post(f"/api/v1/jobs/{job.id}/cancel", data={}, content_type="application/json")
    assert row(job.id).cancel_requested is True
    fake_clock.advance(61)
    run_once()
    assert row(job.id).state == "CANCELLED" and not row(job.id).cancel_requested


def test_a09_r02_stale_worker_result_is_rejected(
    user: Any, fake_clock: FakeClock, no_jitter: None
) -> None:
    """A09-R02: after takeover, the old worker's checkpoint/result are discarded (lease_token)."""
    gate = Gate()
    attempts: list[int] = []
    late_errors: list[str] = []

    def handler(ctx: JobContext) -> Done:
        attempts.append(ctx.attempt)
        if ctx.attempt == 1:
            gate.block()  # worker A is alive but its lease expired meanwhile
            try:
                ctx.checkpoint("late_step", {"from": "stale worker"})
            except interfaces.LeaseLost:
                late_errors.append("LeaseLost")
            return Done({"by": "stale"})
        return Done({"by": "worker_b"})

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()

    fake_clock.advance(61)
    assert engine.recover_expired() == 1
    assert row(job.id).state == "RETRYING"
    fake_clock.advance(5)
    assert run_once() == 1  # worker B takes over (attempt 2)
    assert row(job.id).state == "SUCCESS"

    gate.release.set()
    thread.join(10)
    final = row(job.id)
    assert final.state == "SUCCESS" and final.attempt == 2
    assert final.result_summary == {"by": "worker_b"}
    assert late_errors == ["LeaseLost"]
    assert not JobStep.objects.filter(job_id=job.id, name="late_step").exists()
    assert attempts == [1, 2]


def test_a09_r02_stale_worker_cannot_finish_job(user: Any, fake_clock: FakeClock) -> None:
    """A09-R02: finish_running with an outdated lease token changes nothing."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    claimed = engine.claim_next("w1", ["DRIVE_SYNC"])
    assert claimed is not None
    stale = uuid.uuid4()
    assert engine.finish_running(job.id, stale, engine.decide_success({})) is None
    assert row(job.id).state == "RUNNING"
    assert engine.finish_running(job.id, claimed.lease_token, engine.decide_success({})) is not None
    assert row(job.id).state == "SUCCESS"


def test_a09_r02_heartbeat_extends_lease(user: Any, fake_clock: FakeClock) -> None:
    """A09-R02: while the handler runs, the heartbeat thread pushes lease_until forward."""
    gate = Gate()
    register("DRIVE_SYNC", _blocking(gate))
    job = enqueue(user, drive_request())
    worker = make_worker(heartbeat_seconds=0.05)
    thread = run_in_thread(lambda: worker.run(once=True))
    gate.wait_inside()
    first = row(job.id).lease_until
    assert first is not None
    fake_clock.advance(30)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        current = row(job.id).lease_until
        if current is not None and current > first:
            break
        time.sleep(0.05)
    assert current is not None and current > first
    # the lease was extended, so it is not stale even though 59 s passed in job time
    fake_clock.advance(29)
    assert engine.recover_expired() == 0
    gate.release.set()
    thread.join(10)
    assert row(job.id).state == "SUCCESS"


def test_a09_r02_two_workers_never_run_the_same_job(user: Any) -> None:
    """A09-R02: 3 workers x 12 jobs: each job runs exactly once (SKIP LOCKED)."""
    executed: list[uuid.UUID] = []
    guard = threading.Lock()

    def handler(ctx: JobContext) -> Done:
        time.sleep(0.02)
        with guard:
            executed.append(ctx.job_id)
        return Done()

    register("ASSET_UPLOAD", handler)  # no concurrency key: free parallelism
    jobs = [enqueue(user, asset_request()) for _ in range(12)]
    totals: list[int] = []

    def work() -> None:
        totals.append(make_worker().run(once=True))

    threads = [run_in_thread(work) for _ in range(3)]
    for t in threads:
        t.join(30)
    assert sorted(executed) == sorted(j.id for j in jobs)
    assert len(executed) == len(set(executed)) == 12
    assert sum(totals) == 12
    assert set(Job.objects.values_list("state", flat=True)) == {"SUCCESS"}
    assert set(Job.objects.values_list("attempt", flat=True)) == {1}


def test_a09_r02_simultaneous_claim_has_a_single_winner(user: Any) -> None:
    """A09-R02: N threads claim at the same instant; exactly one gets the job."""
    register("ASSET_UPLOAD", lambda ctx: Done())
    enqueue(user, asset_request())
    barrier = threading.Barrier(6)
    results: list[Job | None] = []

    def claim(i: int) -> None:
        barrier.wait(10)
        results.append(engine.claim_next(f"w{i}", ["ASSET_UPLOAD"]))

    threads = [run_in_thread(lambda i=i: claim(i)) for i in range(6)]  # type: ignore[misc]
    for t in threads:
        t.join(20)
    winners = [r for r in results if r is not None]
    assert len(results) == 6 and len(winners) == 1
    assert winners[0].attempt == 1


def test_a09_r02_same_concurrency_key_runs_one_at_a_time_in_order(user: Any) -> None:
    """A09-R02: jobs on the same post never overlap and run in enqueue order."""
    state = {"active": 0, "max_active": 0}
    order: list[uuid.UUID] = []
    guard = threading.Lock()

    def handler(ctx: JobContext) -> Done:
        with guard:
            state["active"] += 1
            state["max_active"] = max(state["max_active"], state["active"])
            order.append(ctx.job_id)
        time.sleep(0.05)
        with guard:
            state["active"] -= 1
        return Done()

    register("DRIVE_SYNC", handler)
    post = uuid.uuid4()
    jobs = [enqueue(user, drive_request(post, revision=i)) for i in range(4)]
    threads = [run_in_thread(lambda: run_once()) for _ in range(3)]
    for t in threads:
        t.join(30)
    assert state["max_active"] == 1
    assert order == [j.id for j in jobs]
    assert set(Job.objects.values_list("state", flat=True)) == {"SUCCESS"}


def test_a09_r02_different_posts_run_in_parallel(user: Any) -> None:
    """A09-R02: serialisation is per concurrency key, not global."""
    barrier = threading.Barrier(2, timeout=10)

    def handler(ctx: JobContext) -> Done:
        barrier.wait()  # both jobs must be inside their handlers at the same time
        return Done()

    register("DRIVE_SYNC", handler)
    enqueue(user, drive_request())
    enqueue(user, drive_request())
    threads = [run_in_thread(lambda: run_once()) for _ in range(2)]
    for t in threads:
        t.join(20)
    assert set(Job.objects.values_list("state", flat=True)) == {"SUCCESS"}


def test_a09_r02_blocked_by_waits_behind_review_required(user: Any, api: Any) -> None:
    """A09-R02: a later job on the same key stays PENDING (blocked_by) behind REVIEW_REQUIRED."""

    def handler(ctx: JobContext) -> Done | NeedsReview:
        if ctx.request.revision == 1 and ctx.resolution is None:
            return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")
        return Done()

    register("DRIVE_SYNC", handler)
    post = uuid.uuid4()
    first = enqueue(user, drive_request(post, revision=1))
    second = enqueue(user, drive_request(post, revision=2))
    from tests.helpers import assert_matches

    body = assert_matches(api.get(f"/api/v1/jobs/{second.id}"), "Job.json")
    assert body["state"] == "PENDING" and body["blocked_by"] == str(first.id)

    run_once()
    assert row(first.id).state == "REVIEW_REQUIRED"
    assert row(second.id).state == "PENDING" and row(second.id).attempt == 0  # waits, not rejected
    body = assert_matches(api.get(f"/api/v1/jobs/{second.id}"), "Job.json")
    assert body["blocked_by"] == str(first.id)
    assert "blocked_by" not in assert_matches(api.get(f"/api/v1/jobs/{first.id}"), "Job.json")

    token = row(first.id).review["token"]  # type: ignore[index]
    api.post(
        f"/api/v1/jobs/{first.id}/resolve",
        data={"decision": "ABORT", "review_token": token, "idempotency_key": str(uuid.uuid4())},
        content_type="application/json",
    )
    body = assert_matches(api.get(f"/api/v1/jobs/{second.id}"), "Job.json")
    assert "blocked_by" not in body  # the blocker is gone
    run_once()
    assert row(second.id).state == "SUCCESS"


def test_a09_r02_failed_job_does_not_hold_the_key(user: Any) -> None:
    """A09-R02: FAILED releases the concurrency key; the next job runs."""

    def handler(ctx: JobContext) -> Done:
        if ctx.request.revision == 1:
            raise app_error("VALIDATION_FAILED", 422, False)
        return Done()

    register("DRIVE_SYNC", handler)
    post = uuid.uuid4()
    first = enqueue(user, drive_request(post, revision=1))
    second = enqueue(user, drive_request(post, revision=2))
    run_once()
    assert row(first.id).state == "FAILED" and row(second.id).state == "SUCCESS"


def test_a09_r02_retried_failed_job_waits_for_running_job_with_same_key(
    user: Any, api: Any
) -> None:
    """A09-R02: a FAILED job retried while a later job runs does not run concurrently with it."""
    gate = Gate()
    running = {"count": 0, "max": 0}

    def handler(ctx: JobContext) -> Done:
        if ctx.request.revision == 1 and ctx.attempt == 1 and ctx.resolution is None:
            if not getattr(handler, "failed_once", False):
                handler.failed_once = True  # type: ignore[attr-defined]
                raise app_error("VALIDATION_FAILED", 422, False)
        running["count"] += 1
        running["max"] = max(running["max"], running["count"])
        if ctx.request.revision == 2:
            gate.block()
        running["count"] -= 1
        return Done()

    register("DRIVE_SYNC", handler)
    post = uuid.uuid4()
    first = enqueue(user, drive_request(post, revision=1))
    run_once()
    assert row(first.id).state == "FAILED"
    second = enqueue(user, drive_request(post, revision=2))
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()
    api.post(f"/api/v1/jobs/{first.id}/retry", data={}, content_type="application/json")
    assert run_once() == 0  # first (older, PENDING again) must wait for the running second
    assert row(first.id).state == "PENDING"
    gate.release.set()
    thread.join(10)
    run_once()
    assert row(second.id).state == "SUCCESS" and row(first.id).state == "SUCCESS"
    assert running["max"] == 1


def test_a09_r02_supersede_pending_cancels_older_waiting_jobs(
    user: Any, fake_clock: FakeClock, api: Any
) -> None:
    """A09-R02: supersede_pending cancels PENDING/RETRYING of the same key, not RUNNING/REVIEW."""
    gate = Gate()

    def handler(ctx: JobContext) -> Done | NeedsReview:
        rev = ctx.request.revision
        if rev == 10:
            gate.block()
        if rev == 20:
            raise app_error("RATE_LIMITED", 429, True)
        if rev == 30:
            return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")
        return Done()

    register("DRIVE_SYNC", handler, supersede_pending=True)
    post = uuid.uuid4()

    # PENDING is superseded
    old = enqueue(user, drive_request(post, revision=1))
    new = enqueue(user, drive_request(post, revision=2))
    cancelled = row(old.id)
    assert cancelled.state == "CANCELLED" and cancelled.error is not None
    assert cancelled.error["code"] == "A09_SUPERSEDED" and cancelled.error["retryable"] is False
    assert row(new.id).state == "PENDING"
    run_once()

    # RETRYING is superseded
    retrying = enqueue(user, drive_request(post, revision=20))
    run_once()
    assert row(retrying.id).state == "RETRYING"
    enqueue(user, drive_request(post, revision=21))
    assert row(retrying.id).state == "CANCELLED"
    run_once()

    # REVIEW_REQUIRED is not superseded (and keeps the later job waiting)
    reviewing = enqueue(user, drive_request(post, revision=30))
    run_once()
    assert row(reviewing.id).state == "REVIEW_REQUIRED"
    later = enqueue(user, drive_request(post, revision=31))
    assert row(reviewing.id).state == "REVIEW_REQUIRED" and row(later.id).state == "PENDING"
    token = row(reviewing.id).review["token"]  # type: ignore[index]
    api.post(
        f"/api/v1/jobs/{reviewing.id}/resolve",
        data={"decision": "ABORT", "review_token": token, "idempotency_key": str(uuid.uuid4())},
        content_type="application/json",
    )
    run_once()

    # RUNNING is not superseded
    running = enqueue(user, drive_request(post, revision=10))
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()
    newer = enqueue(user, drive_request(post, revision=11))
    assert row(running.id).state == "RUNNING" and row(newer.id).state == "PENDING"
    gate.release.set()
    thread.join(10)
    run_once()
    assert row(running.id).state == "SUCCESS" and row(newer.id).state == "SUCCESS"


def test_a09_r02_idempotency_key_is_unique_per_owner_at_db_level(user: Any, other: Any) -> None:
    """A09-R02: same key from the same owner -> same job; another owner gets its own job."""
    register("DRIVE_SYNC", lambda ctx: Done())
    request = drive_request()
    a1 = enqueue(user, request)
    a2 = enqueue(user, request)
    assert a1.id == a2.id and Job.objects.count() == 1
    b = enqueue(other, request)
    assert b.id != a1.id and b.owner_id == other.pk


def test_a09_r02_concurrent_enqueue_same_key_creates_one_job(user: Any) -> None:
    """A09-R02: racing enqueues with one idempotency key all return the single created job."""
    register("DRIVE_SYNC", lambda ctx: Done())
    request = drive_request()
    barrier = threading.Barrier(5)
    ids: list[uuid.UUID] = []
    errors: list[BaseException] = []

    def go() -> None:
        try:
            barrier.wait(10)
            ids.append(enqueue(user, request).id)
        except BaseException as exc:
            errors.append(exc)

    threads = [run_in_thread(go) for _ in range(5)]
    for t in threads:
        t.join(20)
    assert not errors and len(set(ids)) == 1 and Job.objects.count() == 1


def test_a09_r02_dedupe_key_returns_existing_active_job(user: Any) -> None:
    """A09-R02: dedupe_key is unique among active jobs; after completion a new job is made."""
    register("VERSION_PRESERVE", lambda ctx: Done())
    key = "VERSION_PRESERVE:post:3:IMPORTANT"
    post = uuid.uuid4()

    def req() -> interfaces.JobRequestData:
        return drive_request(post, revision=3, kind="VERSION_PRESERVE")

    first = enqueue(user, req(), dedupe_key=key)
    second = enqueue(user, req(), dedupe_key=key)
    assert first.id == second.id and Job.objects.count() == 1
    run_once()
    third = enqueue(user, req(), dedupe_key=key)
    assert third.id != first.id and Job.objects.count() == 2


def test_a09_r02_graceful_stop_waits_for_running_job(user: Any) -> None:
    """A09-R02: SIGTERM mid-job: the job finishes (within grace), no new job is claimed."""
    gate = Gate()

    def handler(ctx: JobContext) -> Done:
        gate.block()
        return Done()

    register("ASSET_UPLOAD", handler)
    first = enqueue(user, asset_request())
    second = enqueue(user, asset_request())
    worker = make_worker()
    thread = run_in_thread(lambda: worker.run())
    gate.wait_inside()
    worker.request_stop()
    gate.release.set()
    thread.join(10)
    assert not thread.is_alive()
    states_by_id = {j.id: j.state for j in Job.objects.all()}
    assert states_by_id[first.id] == "SUCCESS" and states_by_id[second.id] == "PENDING"


def test_a09_r02_shutdown_grace_exceeded_leaves_lease_for_recovery(
    user: Any, fake_clock: FakeClock
) -> None:
    """A09-R02: if the job outlives the grace period the worker exits; recovery takes it later."""
    gate = Gate()
    register("ASSET_UPLOAD", _blocking(gate))
    job = enqueue(user, asset_request())
    worker = make_worker(shutdown_grace=0.2)
    thread = run_in_thread(lambda: worker.run())
    gate.wait_inside()
    worker.request_stop()
    thread.join(10)
    assert not thread.is_alive()
    assert row(job.id).state == "RUNNING"
    fake_clock.advance(61)
    assert engine.recover_expired() == 1
    assert row(job.id).state == "RETRYING"
    gate.release.set()


def test_a09_r02_run_worker_command_once_and_max_jobs(user: Any) -> None:
    """A09-R02: ``manage.py run_worker --once`` / ``--max-jobs`` (the compose worker command)."""
    register("ASSET_UPLOAD", lambda ctx: Done())
    for _ in range(3):
        enqueue(user, asset_request())
    call_command("run_worker", "--max-jobs", "1", "--poll-interval", "0.01")
    assert Job.objects.filter(state="SUCCESS").count() == 1
    call_command("run_worker", "--once", "--poll-interval", "0.01")
    assert Job.objects.filter(state="SUCCESS").count() == 3


def test_a09_r02_worker_start_recovers_stale_leases(user: Any, fake_clock: FakeClock) -> None:
    """A09-R02: a worker recovers stale leases at start, before claiming anything."""
    register("ASSET_UPLOAD", lambda ctx: (_ for _ in ()).throw(WorkerKilled()))
    job = enqueue(user, asset_request())
    run_once()
    assert row(job.id).state == "RUNNING"
    fake_clock.advance(61)
    interfaces._HANDLERS.clear()  # the new worker has no handler: recovery must still happen
    run_once()
    assert row(job.id).state == "RETRYING"


def test_a09_db_connection_is_postgres() -> None:
    """The suite really runs on PostgreSQL (SKIP LOCKED is unavailable elsewhere)."""
    assert connection.vendor == "postgresql"

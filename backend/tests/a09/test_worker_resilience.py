"""S1 review M-1/M-2: JSON-unsafe results and stuck handlers must not stop the worker."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

import pytest
from django.utils import timezone

from apps.jobs import engine
from apps.jobs.interfaces import Done, JobContext, NeedsReview
from tests.a09.support import (
    FakeClock,
    Gate,
    drive_request,
    enqueue,
    make_worker,
    register,
    row,
    run_in_thread,
)

pytestmark = pytest.mark.django_db(transaction=True)


def _j(value: Any) -> Any:
    assert value is not None
    return value


def _record(ran: list[int]) -> Done:
    ran.append(1)
    return Done()


def test_a09_s1_m1_non_json_summary_is_stored_as_json(user: Any) -> None:
    at = timezone.now()
    ident = uuid.uuid4()
    register("DRIVE_SYNC", lambda ctx: Done(summary={"at": at, "id": ident}))
    job = enqueue(user, drive_request())
    make_worker().run(once=True)
    done = row(job.id)
    assert done.state == "SUCCESS"
    assert _j(done.result_summary)["id"] == str(ident)
    stored = datetime.fromisoformat(_j(done.result_summary)["at"].replace("Z", "+00:00"))
    assert abs((stored - at).total_seconds()) < 0.001  # DjangoJSONEncoder keeps milliseconds


def test_a09_s1_m1_non_json_review_details_and_unserialisable_values(user: Any) -> None:
    ident = uuid.uuid4()

    def review(ctx: JobContext) -> NeedsReview:
        return NeedsReview("OUTCOME_UNKNOWN", ("RETRY",), "확인 필요", {"id": ident})

    register("DRIVE_SYNC", review)
    register("POST_DELETE", lambda ctx: Done(summary={"bad": object()}))
    first = enqueue(user, drive_request())
    second = enqueue(user, drive_request(kind="POST_DELETE"))
    make_worker().run(once=True)
    assert row(first.id).state == "REVIEW_REQUIRED"
    assert _j(row(first.id).review)["details"] == {"id": str(ident)}
    bad = row(second.id)
    assert bad.state == "FAILED" and _j(bad.error)["code"] == "INTERNAL_ERROR"


def test_a09_s1_m1_unexpected_exception_in_result_handling_keeps_worker_alive(
    user: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = {"n": 0}
    real = engine.decide_success

    def exploding(summary: Any) -> Any:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom while handling result")
        return real(summary)

    monkeypatch.setattr(engine, "decide_success", exploding)
    register("DRIVE_SYNC", lambda ctx: Done(summary={"ok": True}))
    first = enqueue(user, drive_request())
    second = enqueue(user, drive_request())
    assert make_worker().run(once=True) == 2  # same worker loop processed both
    failed = row(first.id)
    assert failed.state == "FAILED" and _j(failed.error)["code"] == "INTERNAL_ERROR"
    assert _j(failed.error)["trace_id"] == failed.trace_id
    assert row(second.id).state == "SUCCESS"


def test_a09_s1_m2_max_runtime_expires_lease_and_retries(
    user: Any, fake_clock: FakeClock, settings: Any, no_jitter: None
) -> None:
    settings.AIBW_JOB_MAX_RUNTIME_SECONDS = 300
    gate = Gate()
    attempts: list[int] = []

    def handler(ctx: JobContext) -> Done:
        attempts.append(ctx.attempt)
        if ctx.attempt == 1:
            gate.block()  # stuck external call; heartbeats must not keep it alive forever
        return Done({"attempt": ctx.attempt})

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: make_worker().run(once=True))
    gate.wait_inside()
    fake_clock.advance(301)
    thread.join(10)
    assert not thread.is_alive(), "worker stayed blocked on the stuck handler"
    timed_out = row(job.id)
    assert timed_out.state == "RETRYING"
    assert (
        _j(timed_out.error)["code"] == "A09_LEASE_EXPIRED"
        and _j(timed_out.error)["retryable"] is True
    )
    gate.release.set()
    fake_clock.advance(60)
    make_worker().run(once=True)
    final = row(job.id)
    assert final.state == "SUCCESS" and final.attempt == 2
    assert attempts == [1, 2]


def test_a09_s1_m2_max_runtime_exhausted_attempts_need_review(
    user: Any, fake_clock: FakeClock, settings: Any
) -> None:
    settings.AIBW_JOB_MAX_RUNTIME_SECONDS = 300
    gate = Gate()

    def handler(ctx: JobContext) -> Done:
        gate.block()
        return Done()

    register("DRIVE_SYNC", handler, max_attempts=1)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: make_worker().run(once=True))
    gate.wait_inside()
    fake_clock.advance(301)
    thread.join(10)
    stuck = row(job.id)
    assert stuck.state == "REVIEW_REQUIRED" and _j(stuck.review)["reason"] == "OUTCOME_UNKNOWN"
    gate.release.set()


def test_a09_s1_l5_claim_rechecks_serialisation_under_the_key_lock(
    user: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A retry committing between the claim query and the key lock must not allow two RUNNING."""
    from apps.jobs import states
    from apps.jobs.models import Job

    register("DRIVE_SYNC", lambda ctx: Done())
    post = uuid.uuid4()
    older = enqueue(user, drive_request(post))
    newer = enqueue(user, drive_request(post))
    Job.objects.filter(id=older.id).update(state=states.FAILED)  # claim query sees only `newer`
    real_lock = engine._lock_concurrency_key

    def lock_after_retry(key: str) -> None:
        Job.objects.filter(id=older.id).update(state=states.PENDING)  # the retry commits now
        real_lock(key)

    monkeypatch.setattr(engine, "_lock_concurrency_key", lock_after_retry)
    assert engine.claim_next("w1", ["DRIVE_SYNC"]) is None
    assert row(newer.id).state == "PENDING"
    monkeypatch.setattr(engine, "_lock_concurrency_key", real_lock)
    claimed = engine.claim_next("w1", ["DRIVE_SYNC"])
    assert claimed is not None and claimed.id == older.id


def test_a09_s1_l6_disabled_owner_job_is_not_executed(user: Any) -> None:
    ran: list[int] = []
    register("DRIVE_SYNC", lambda ctx: _record(ran))
    job = enqueue(user, drive_request())
    user.is_active = False
    user.save(update_fields=["is_active"])
    make_worker().run(once=True)
    failed = row(job.id)
    assert ran == [] and failed.state == "FAILED"
    assert _j(failed.error)["code"] == "PERMISSION_DENIED"


def test_a09_s1_l7_request_field_limits(api: Any, user: Any) -> None:
    register("DRIVE_SYNC", lambda ctx: Done())
    base = {
        "kind": "DRIVE_SYNC",
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
    }
    for extra in ({"destination_id": "x" * 256}, {"revision": 2**63}):
        resp = api.post("/api/v1/jobs", data={**base, **extra}, content_type="application/json")
        assert resp.status_code == 422, resp.content

"""S5 additions to A09-Core (MODULE_CONTRACTS 19.7): listeners, heartbeats, periodic tasks,
queue stats, active-job listing and ``confirm_token``."""

from __future__ import annotations

import json
import logging
import threading
import uuid
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from django.core.management import call_command

from apps.jobs import clock, heartbeat, interfaces, services
from apps.jobs.interfaces import (
    Done,
    JobEvent,
    JobRequestData,
    NeedsReview,
    beat,
    list_active_jobs,
    list_heartbeats,
    queue_stats,
    register_job_listener,
    register_periodic,
)
from apps.jobs.models import PeriodicRun, ProcessHeartbeat
from tests.a09.support import (
    Gate,
    asset_request,
    drive_request,
    enqueue,
    make_worker,
    register,
    row,
    run_in_thread,
)
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def isolated_listeners(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Other apps register listeners/periodic tasks in ready(); these tests start empty."""
    monkeypatch.setattr(interfaces, "_LISTENERS", [])
    monkeypatch.setattr(interfaces, "_PERIODIC", {})
    yield


def _collect() -> list[JobEvent]:
    events: list[JobEvent] = []
    register_job_listener(events.append)
    return events


# --- confirm_token ---------------------------------------------------------------------------


def test_a09_s5_confirm_token_defaults_to_none() -> None:
    assert drive_request().confirm_token is None
    assert JobRequestData(kind="POST_DELETE", idempotency_key=uuid.uuid4()).confirm_token is None


def test_a09_s5_confirm_token_reaches_the_validator_but_is_never_stored(
    user: Any, api: Any
) -> None:
    seen: list[str | None] = []
    register(
        "POST_DELETE",
        lambda ctx: Done(),
        validate=lambda req, owner: seen.append(req.confirm_token),
    )
    token = "t" * 40
    body = {
        "kind": "POST_DELETE",
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
        "revision": 3,
        "confirm_token": token,
    }
    resp = api.post("/api/v1/jobs", data=json.dumps(body), content_type="application/json")
    job = assert_matches(resp, "Job.json", 202)
    assert seen == [token]
    assert token not in json.dumps(job)
    stored = row(uuid.UUID(job["id"]))
    assert token not in json.dumps(stored.request)
    assert "confirm_token" not in stored.request


@pytest.mark.parametrize(
    ("extra", "kind"),
    [({"confirm_token": "t" * 40}, "DRIVE_SYNC"), ({"confirm_token": "short"}, "POST_DELETE")],
)
def test_a09_s5_confirm_token_validation(api: Any, extra: dict[str, Any], kind: str) -> None:
    register("DRIVE_SYNC", lambda ctx: Done())
    register("POST_DELETE", lambda ctx: Done())
    body = {
        "kind": kind,
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
        "revision": 1,
        **extra,
    }
    resp = api.post("/api/v1/jobs", data=json.dumps(body), content_type="application/json")
    assert_error_body(resp, "VALIDATION_FAILED", 422)


def test_a09_s5_confirm_token_does_not_change_the_replay_hash(user: Any) -> None:
    register("POST_DELETE", lambda ctx: Done())
    post, key = uuid.uuid4(), uuid.uuid4()
    first = enqueue(user, drive_request(post, key=key, kind="POST_DELETE"))
    again = JobRequestData(
        kind="POST_DELETE",
        idempotency_key=key,
        post_id=post,
        revision=1,
        confirm_token="x" * 40,
    )
    assert enqueue(user, again).id == first.id


# --- listeners -------------------------------------------------------------------------------


def test_a09_s5_listener_sees_every_transition_in_order(user: Any) -> None:
    events = _collect()

    def handler(ctx: Any) -> Done:
        ctx.checkpoint("upload_done", {"n": 1})
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    make_worker().run(once=True)
    assert [(e.from_state, e.to_state) for e in events] == [
        (None, "PENDING"),
        ("PENDING", "RUNNING"),
        ("RUNNING", "SUCCESS"),
    ]
    last = events[-1]
    assert (last.job_id, last.owner_id, last.kind, last.attempt) == (
        job.id,
        user.pk,
        "DRIVE_SYNC",
        1,
    )
    assert last.completed_steps == ("upload_done",)
    assert last.trace_id == row(job.id).trace_id
    assert last.post_id == job.post_id and last.error_code is None


def test_a09_s5_listener_gets_error_code_review_reason_and_resolution_flow(user: Any) -> None:
    events = _collect()
    register("DRIVE_SYNC", lambda ctx: NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌"))

    def broken(ctx: Any) -> Done:
        from shared.errors import AppError

        raise AppError("A05_BAD", 502, "bad", False)

    register("POST_DELETE", broken)
    review = enqueue(user, drive_request())
    failed = enqueue(user, drive_request(kind="POST_DELETE"))
    make_worker().run(once=True)
    by_job = {(e.job_id, e.to_state): e for e in events}
    assert by_job[(review.id, "REVIEW_REQUIRED")].review_reason == "CONFLICT"
    assert by_job[(failed.id, "FAILED")].error_code == "A05_BAD"
    events.clear()
    services.retry(failed.id, actor_id=user.pk)
    token = (row(review.id).review or {})["token"]
    services.resolve(
        review.id,
        actor_id=user.pk,
        decision="ABORT",
        review_token=token,
        idempotency_key=uuid.uuid4(),
    )
    assert {(e.job_id, e.from_state, e.to_state) for e in events} == {
        (failed.id, "FAILED", "PENDING"),
        (review.id, "REVIEW_REQUIRED", "CANCELLED"),
    }


def test_a09_s5_cancel_and_supersede_emit_events(user: Any) -> None:
    events = _collect()
    register("DRIVE_SYNC", lambda ctx: Done(), supersede_pending=True)
    post = uuid.uuid4()
    first = enqueue(user, drive_request(post, revision=1))
    enqueue(user, drive_request(post, revision=2))  # supersedes the pending first one
    assert (first.id, "PENDING", "CANCELLED") in {
        (e.job_id, e.from_state, e.to_state) for e in events
    }
    other_job = enqueue(user, drive_request())
    services.cancel(other_job.id, actor_id=user.pk)
    assert events[-1].to_state == "CANCELLED" and events[-1].job_id == other_job.id


def test_a09_s5_listener_exception_rolls_back_only_its_writes(
    user: Any, caplog: pytest.LogCaptureFixture
) -> None:
    register("DRIVE_SYNC", lambda ctx: Done())

    def bad(event: JobEvent) -> None:
        if event.to_state == "SUCCESS":
            ProcessHeartbeat.objects.create(process="worker", instance="from-bad-listener")
            raise RuntimeError("listener bug")

    good: list[str] = []
    register_job_listener(bad)
    register_job_listener(lambda e: good.append(e.to_state))
    job = enqueue(user, drive_request())
    with caplog.at_level(logging.ERROR, logger="apps.jobs.engine"):
        make_worker().run(once=True)
    assert row(job.id).state == "SUCCESS"  # the transition stays
    assert not ProcessHeartbeat.objects.filter(instance="from-bad-listener").exists()
    assert good == ["PENDING", "RUNNING", "SUCCESS"]  # later listeners still run
    assert any(r.getMessage() == "job_listener_failed" for r in caplog.records)


def test_a09_s5_listener_writes_share_the_transition_transaction(user: Any) -> None:
    """Rolling the transition back also rolls back what a listener wrote."""
    from django.db import transaction

    register("DRIVE_SYNC", lambda ctx: Done())

    def write_heartbeat(e: JobEvent) -> None:
        ProcessHeartbeat.objects.create(process="worker", instance=f"ev-{e.to_state}")

    register_job_listener(write_heartbeat)

    class Abort(Exception):
        pass

    with pytest.raises(Abort), transaction.atomic():
        enqueue(user, drive_request())
        assert ProcessHeartbeat.objects.filter(instance="ev-PENDING").exists()
        raise Abort
    assert not ProcessHeartbeat.objects.exists()


def test_a09_s5_registering_a_listener_twice_is_a_noop() -> None:
    calls: list[JobEvent] = []
    register_job_listener(calls.append)
    register_job_listener(calls.append)
    assert len(interfaces.registered_listeners()) == 1


# --- list_active_jobs ------------------------------------------------------------------------


def test_a09_s5_list_active_jobs(user: Any, other: Any) -> None:
    register("DRIVE_SYNC", lambda ctx: Done())
    register("POST_DELETE", lambda ctx: NeedsReview("CONFLICT", ("KEEP_MINE",), "확인"))
    register("ASSET_UPLOAD", lambda ctx: Done())
    post = uuid.uuid4()
    pending = enqueue(user, drive_request(post))
    review = enqueue(user, drive_request(post, kind="POST_DELETE"))
    enqueue(user, drive_request())  # another post
    enqueue(other, drive_request(post, revision=9))  # another owner
    make_worker().run(once=True)  # pending DRIVE_SYNCs finish; the delete asks for review
    keep = enqueue(user, drive_request(post, revision=5))
    active = list_active_jobs(user.pk, post_id=post)
    assert {j.id for j in active} == {review.id, keep.id}
    assert {j.state for j in active} == {"REVIEW_REQUIRED", "PENDING"}
    assert [j.id for j in list_active_jobs(user.pk, post_id=post, kinds=["POST_DELETE"])] == [
        review.id
    ]
    assert list_active_jobs(user.pk, post_id=uuid.uuid4()) == []
    assert pending.id not in {j.id for j in active}


# --- heartbeats ------------------------------------------------------------------------------


def test_a09_s5_beat_upserts_and_validates(fake_clock: Any) -> None:
    beat("sync_scheduler", "host:1")
    first = list_heartbeats()[0]
    fake_clock.advance(seconds=30)
    beat("sync_scheduler", "host:1")
    beat("asset_scheduler", "host:2")
    rows = {(h.process, h.instance): h for h in list_heartbeats()}
    assert set(rows) == {("sync_scheduler", "host:1"), ("asset_scheduler", "host:2")}
    again = rows[("sync_scheduler", "host:1")]
    assert again.started_at == first.started_at
    assert (again.last_beat_at - first.last_beat_at).total_seconds() == pytest.approx(30, abs=1)
    with pytest.raises(ValueError):
        beat("cron", "x")  # type: ignore[arg-type]


def test_a09_s5_run_worker_command_beats() -> None:
    assert list_heartbeats() == []
    call_command("run_worker", once=True)
    rows = list_heartbeats()
    assert [h.process for h in rows] == ["worker"]
    assert ":" in rows[0].instance


def test_a09_s5_worker_beats_while_a_long_handler_runs(user: Any) -> None:
    gate = Gate()

    def blocked(ctx: Any) -> Done:
        gate.block()
        return Done()

    register("DRIVE_SYNC", blocked)
    enqueue(user, drive_request())
    worker = make_worker(beat_seconds=0.05)
    thread = run_in_thread(lambda: worker.run(once=False, max_jobs=1))
    gate.wait_inside()
    first = ProcessHeartbeat.objects.get(process="worker").last_beat_at
    deadline = threading.Event()
    for _ in range(100):
        deadline.wait(0.05)
        if ProcessHeartbeat.objects.get(process="worker").last_beat_at > first:
            break
    assert ProcessHeartbeat.objects.get(process="worker").last_beat_at > first
    gate.release.set()
    thread.join(timeout=20)


def test_a09_s5_stale_heartbeats_are_purged_after_seven_days(fake_clock: Any) -> None:
    beat("worker", "old:1")
    fake_clock.advance(days=8)
    beat("worker", "new:2")
    assert heartbeat.purge_stale() == 1
    assert [h.instance for h in list_heartbeats()] == ["new:2"]


def test_a09_s5_sync_scheduler_command_beats() -> None:
    call_command("run_sync_scheduler", once=True)
    assert [h.process for h in list_heartbeats()] == ["sync_scheduler"]


# --- queue_stats -----------------------------------------------------------------------------


def test_a09_s5_queue_stats_empty_and_filled(user: Any, other: Any, fake_clock: Any) -> None:
    empty = queue_stats()
    assert (empty.pending, empty.running, empty.retrying, empty.review_required, empty.failed) == (
        0,
        0,
        0,
        0,
        0,
    )
    assert empty.oldest_pending_seconds is None
    register("DRIVE_SYNC", lambda ctx: Done())
    register("ASSET_UPLOAD", lambda ctx: Done())
    enqueue(user, drive_request())
    fake_clock.advance(seconds=50)
    enqueue(other, asset_request())
    stats = queue_stats()
    assert stats.pending == 2  # all owners
    assert 50 <= (stats.oldest_pending_seconds or 0) < 70
    make_worker().run(once=True)
    assert queue_stats().pending == 0 and queue_stats().oldest_pending_seconds is None


# --- periodic tasks --------------------------------------------------------------------------


def test_a09_s5_periodic_runs_when_due_and_not_before(fake_clock: Any) -> None:
    calls: list[int] = []
    register_periodic("t.one", lambda: calls.append(1), every_seconds=60)
    assert services.run_due_periodic() == ["t.one"]
    assert services.run_due_periodic() == []
    fake_clock.advance(seconds=59)
    assert services.run_due_periodic() == []
    fake_clock.advance(seconds=2)
    assert services.run_due_periodic() == ["t.one"]
    assert calls == [1, 1]
    assert PeriodicRun.objects.get(name="t.one").last_run_at is not None


def test_a09_s5_periodic_failure_is_logged_and_does_not_stop_others(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ran: list[str] = []

    def boom() -> None:
        raise RuntimeError("task bug")

    register_periodic("a.fails", boom, every_seconds=60)
    register_periodic("b.works", lambda: ran.append("b"), every_seconds=60)
    with caplog.at_level(logging.ERROR, logger="apps.jobs.services"):
        assert services.run_due_periodic(limit=5) == ["a.fails", "b.works"]
    assert ran == ["b"]
    assert any(r.getMessage() == "periodic_failed" for r in caplog.records)


def test_a09_s5_periodic_is_claimed_once_across_concurrent_workers() -> None:
    calls: list[int] = []
    lock = threading.Lock()

    def task() -> None:
        with lock:
            calls.append(1)

    register_periodic("t.race", task, every_seconds=3600)
    services.run_due_periodic()  # creates the row and runs once
    calls.clear()
    PeriodicRun.objects.update(last_run_at=clock.now() - timedelta(hours=2))
    start = threading.Barrier(5)

    def contender() -> None:
        start.wait()
        services.run_due_periodic()

    threads = [run_in_thread(contender) for _ in range(5)]
    for t in threads:
        t.join(timeout=20)
    assert calls == [1]


def test_a09_s5_worker_runs_periodic_tasks_between_jobs(user: Any) -> None:
    calls: list[str] = []
    register_periodic("t.worker", lambda: calls.append("x"), every_seconds=3600)
    register("DRIVE_SYNC", lambda ctx: Done())
    enqueue(user, drive_request())
    make_worker().run(once=True)
    assert calls == ["x"]
    make_worker().run(once=True)
    assert calls == ["x"]  # not due again

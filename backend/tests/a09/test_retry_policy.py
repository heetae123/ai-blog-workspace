"""A09-R03: retry classification, backoff schedule, Retry-After, exhaustion. A09-R05: resume."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest

from apps.jobs import retry
from apps.jobs.interfaces import Done, JobContext
from tests.a09.support import (
    FakeClock,
    app_error,
    drive_request,
    enqueue,
    register,
    row,
    run_once,
)

pytestmark = pytest.mark.django_db(transaction=True)


def test_a09_r03_backoff_schedule_without_jitter(no_jitter: None) -> None:
    """A09-R03: waits before retries 1..4 are 2, 4, 8, 16 s."""
    assert [retry.backoff_seconds(n) for n in (1, 2, 3, 4)] == [2.0, 4.0, 8.0, 16.0]


def test_a09_r03_jitter_is_zero_to_25_percent(monkeypatch: pytest.MonkeyPatch) -> None:
    """A09-R03: jitter adds 0~25% of the base wait."""
    monkeypatch.setattr(retry, "jitter_source", lambda: 0.999999)
    assert 2.49 < retry.backoff_seconds(1) <= 2.5
    monkeypatch.setattr(retry, "jitter_source", lambda: 0.5)
    assert retry.backoff_seconds(3) == pytest.approx(9.0)
    monkeypatch.setattr(retry, "jitter_source", lambda: 0.0)
    assert retry.backoff_seconds(2) == 4.0


def test_a09_r03_retry_after_wins_when_larger_and_is_capped(no_jitter: None) -> None:
    """A09-R03: details.retry_after_seconds beats the backoff only when larger; cap 3600 s."""
    assert retry.retry_delay(1, {"retry_after_seconds": 100}) == 100.0
    assert retry.retry_delay(3, {"retry_after_seconds": 1}) == 8.0
    assert retry.retry_delay(1, {"retry_after_seconds": 99999}) == 3600.0
    assert retry.retry_delay(1, {"retry_after_seconds": "soon"}) == 2.0
    assert retry.retry_delay(1, {"retry_after_seconds": -5}) == 2.0
    assert retry.retry_delay(1, None) == 2.0


def test_a09_r03_full_schedule_then_failed_after_max_attempts(
    user: Any, fake_clock: FakeClock, no_jitter: None
) -> None:
    """A09-R03: 5 attempts (1 + 4 retries) at 2/4/8/16 s, then FAILED with the last error."""
    calls: list[int] = []

    def handler(ctx: JobContext) -> Done:
        calls.append(ctx.attempt)
        raise app_error("EXTERNAL_SERVICE_ERROR", 502, True, attempt_seen=ctx.attempt)

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    for attempt, wait in enumerate((2, 4, 8, 16), start=1):
        run_once()
        current = row(job.id)
        assert current.state == "RETRYING" and current.attempt == attempt
        assert current.next_attempt_at is not None
        delta = (current.next_attempt_at - fake_clock()).total_seconds()
        assert wait - 1.5 < delta <= wait + 0.05, (attempt, delta)
        assert run_once() == 0  # not before next_attempt_at
        fake_clock.advance(wait + 0.1)
    run_once()
    final = row(job.id)
    assert calls == [1, 2, 3, 4, 5]
    assert final.state == "FAILED" and final.attempt == 5 == final.max_attempts
    assert final.error and final.error["code"] == "EXTERNAL_SERVICE_ERROR"
    assert final.error["details"] == {"attempt_seen": 5}  # last error kept
    assert final.finished_at and final.next_attempt_at is None


def test_a09_r03_retry_after_seconds_sets_next_attempt(
    user: Any, fake_clock: FakeClock, no_jitter: None
) -> None:
    """A09-R03: a 429 with Retry-After 120 s waits 120 s, not 2 s."""

    def handler(ctx: JobContext) -> Done:
        raise app_error("RATE_LIMITED", 429, True, retry_after_seconds=120)

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    waiting = row(job.id)
    assert waiting.next_attempt_at is not None
    assert 119 < (waiting.next_attempt_at - fake_clock()).total_seconds() <= 120.5


def test_a09_r03_retry_after_is_capped_at_one_hour(user: Any, fake_clock: FakeClock) -> None:
    """A09-R03: absurd Retry-After values are capped at 3600 s."""

    def handler(ctx: JobContext) -> Done:
        raise app_error("RATE_LIMITED", 429, True, retry_after_seconds=10**7)

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    waiting = row(job.id)
    assert waiting.next_attempt_at is not None
    delta = waiting.next_attempt_at - fake_clock()
    assert timedelta(seconds=3599) < delta <= timedelta(seconds=3600, milliseconds=500)


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("RATE_LIMITED", 429),
        ("EXTERNAL_SERVICE_ERROR", 502),
        ("SERVICE_UNAVAILABLE", 503),
        ("A05_DRIVE_API_TIMEOUT", 504),
    ],
)
def test_a09_r03_retryable_errors_are_retried(user: Any, code: str, status: int) -> None:
    """A09-R03: retryable=True errors (429, 502, 503, module timeout) -> RETRYING."""

    def handler(ctx: JobContext) -> Done:
        raise app_error(code, status, True)

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    assert row(job.id).state == "RETRYING"
    assert (row(job.id).error or {})["code"] == code


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("PERMISSION_DENIED", 403),
        ("REVISION_CONFLICT", 409),
        ("DUPLICATE_REQUEST", 409),
        ("VALIDATION_FAILED", 422),
        ("A10_CONNECTION_REAUTH_REQUIRED", 409),
        ("AUTH_REQUIRED", 401),
        ("NOT_FOUND", 404),
    ],
)
def test_a09_r03_non_retryable_errors_fail_immediately(user: Any, code: str, status: int) -> None:
    """A09-R03: 401/403/404/409/validation errors are not retried automatically."""

    def handler(ctx: JobContext) -> Done:
        raise app_error(code, status, False)

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    failed = row(job.id)
    assert failed.state == "FAILED" and failed.attempt == 1
    assert failed.error is not None and failed.error["code"] == code
    assert failed.error["retryable"] is False


def test_a09_r03_unhandled_exception_is_internal_error_without_leak(user: Any) -> None:
    """A09-R03: an unexpected exception -> FAILED INTERNAL_ERROR; its text never reaches the job."""

    def handler(ctx: JobContext) -> Done:
        raise RuntimeError("secret-token=abc123 leaked")

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    failed = row(job.id)
    assert failed.state == "FAILED" and failed.error is not None
    assert failed.error["code"] == "INTERNAL_ERROR" and failed.error["retryable"] is False
    assert "abc123" not in str(failed.error)


def test_a09_r03_registration_max_attempts_is_used(user: Any, no_jitter: None) -> None:
    """A09-R03: max_attempts from register_handler bounds the retries."""

    def handler(ctx: JobContext) -> Done:
        raise app_error("RATE_LIMITED", 429, True)

    register("DRIVE_SYNC", handler, max_attempts=1)
    job = enqueue(user, drive_request())
    assert job.max_attempts == 1
    run_once()
    assert row(job.id).state == "FAILED"


def test_a09_r05_retry_reuses_finished_steps(user: Any, api: Any) -> None:
    """A09-R05: Drive step done, GitHub-like step fails; after retry only the second step runs."""
    executed: list[str] = []
    fail_second = {"on": True}

    def handler(ctx: JobContext) -> Done:
        if ctx.completed("drive_upload") is None:
            executed.append("drive_upload")
            ctx.checkpoint("drive_upload", {"external_id": "drive-file-1", "hash": "a" * 64})
        else:
            assert ctx.completed("drive_upload") == {
                "external_id": "drive-file-1",
                "hash": "a" * 64,
            }
        if ctx.completed("github_commit") is None:
            ctx.set_step("github_commit")
            executed.append("github_commit")
            if fail_second["on"]:
                raise app_error("VALIDATION_FAILED", 422, False)
            ctx.checkpoint("github_commit", {"commit": "c0ffee"})
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    assert row(job.id).state == "FAILED"
    assert row(job.id).step == "github_commit"
    fail_second["on"] = False
    resp = api.post(f"/api/v1/jobs/{job.id}/retry", data={}, content_type="application/json")
    assert resp.status_code == 202
    run_once()
    assert row(job.id).state == "SUCCESS"
    assert executed == ["drive_upload", "github_commit", "github_commit"]  # upload ran once
    body = api.get(f"/api/v1/jobs/{job.id}").json()
    assert [(s["name"], s["state"]) for s in body["steps"]] == [
        ("drive_upload", "DONE"),
        ("github_commit", "DONE"),
    ]
    assert "result_ref" not in str(body["steps"])  # references stay server-side


def test_a09_r05_checkpoint_rules(user: Any) -> None:
    """A09-R05: step names and result_ref size are validated; a re-checkpoint overwrites."""
    problems: list[str] = []

    def handler(ctx: JobContext) -> Done:
        for bad in ("Bad Name", "1step", "", "x" * 65):
            try:
                ctx.checkpoint(bad, {})
            except ValueError:
                problems.append(bad)
        try:
            ctx.checkpoint("big", {"blob": "x" * 9000})
        except ValueError:
            problems.append("big")
        ctx.checkpoint("same", {"v": 1})
        ctx.checkpoint("same", {"v": 2})
        assert ctx.completed("same") == {"v": 2}
        assert ctx.completed("missing") is None
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    assert row(job.id).state == "SUCCESS"
    assert problems == ["Bad Name", "1step", "", "x" * 65, "big"]
    assert row(job.id).step_records.count() == 1

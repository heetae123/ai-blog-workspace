"""A09-R01: allowed and rejected transitions, driven through the real worker loop and API."""

from __future__ import annotations

import itertools
import uuid
from typing import Any

import pytest
from django.test import Client

from apps.jobs import engine, interfaces, states
from apps.jobs.interfaces import Done, JobContext, JobKind, NeedsReview
from shared.errors import AppError
from tests.a09.support import (
    FakeClock,
    Gate,
    app_error,
    drive_request,
    enqueue,
    make_worker,
    register,
    row,
    run_in_thread,
    run_once,
)
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)

# MODULE_CONTRACTS 10.3, exactly.
ALLOWED = {
    ("PENDING", "RUNNING"),
    ("PENDING", "CANCELLED"),
    ("RUNNING", "SUCCESS"),
    ("RUNNING", "RETRYING"),
    ("RUNNING", "FAILED"),
    ("RUNNING", "REVIEW_REQUIRED"),
    ("RUNNING", "CANCELLED"),
    ("RETRYING", "RUNNING"),
    ("RETRYING", "CANCELLED"),
    ("FAILED", "PENDING"),
    ("REVIEW_REQUIRED", "PENDING"),
    ("REVIEW_REQUIRED", "CANCELLED"),
}


def _post(api: Client, path: str, body: dict[str, Any] | None = None) -> Any:
    return api.post(path, data=body or {}, content_type="application/json")


def test_a09_r01_transition_table_matches_contract() -> None:
    """A09-R01: only the 12 transitions of 10.3 are allowed; every other pair is rejected."""
    for current, target in itertools.product(states.ALL_STATES, repeat=2):
        expected = (current, target) in ALLOWED
        assert states.is_allowed(current, target) is expected, (current, target)
        if expected:
            states.check_transition(current, target)
        else:
            with pytest.raises(AppError) as exc:
                states.check_transition(current, target)
            assert exc.value.code == "A09_INVALID_STATE" and exc.value.http_status == 409
    assert states.TRANSITIONS["SUCCESS"] == frozenset()
    assert states.TRANSITIONS["CANCELLED"] == frozenset()
    assert states.TRANSITIONS["FAILED"] == {"PENDING"}


def test_a09_r01_allowed_actions_per_state() -> None:
    """A09-R01: allowed_actions per state (10.3)."""
    assert states.allowed_actions("PENDING") == ["CANCEL"]
    assert states.allowed_actions("RUNNING") == ["CANCEL"]
    assert states.allowed_actions("RETRYING") == ["CANCEL"]
    assert states.allowed_actions("FAILED") == ["RETRY"]
    assert states.allowed_actions("REVIEW_REQUIRED") == ["RESOLVE", "CANCEL"]
    assert states.allowed_actions("SUCCESS") == []
    assert states.allowed_actions("CANCELLED") == []


def test_a09_r01_engine_apply_refuses_illegal_and_stale_transitions(user: Any) -> None:
    """A09-R01: apply() checks the table and is a conditional UPDATE on the current state."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    with pytest.raises(AppError) as exc:
        engine.apply(job.id, "PENDING", "SUCCESS")
    assert exc.value.code == "A09_INVALID_STATE"
    # Legal pair but the row is not in `current`: nothing is written.
    assert engine.apply(job.id, "RETRYING", "RUNNING") is False
    assert row(job.id).state == "PENDING"


def test_a09_r01_pending_running_success(user: Any) -> None:
    """A09-R01: (none)->PENDING->RUNNING->SUCCESS, attempt and timestamps."""
    seen: list[str] = []

    def handler(ctx: JobContext) -> Done:
        seen.append(row(ctx.job_id).state)
        ctx.checkpoint("upload_file", {"external_id": "f-1"})
        return Done({"files": 1})

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    assert job.state == "PENDING" and job.attempt == 0 and job.started_at is None
    assert run_once() == 1
    assert seen == ["RUNNING"]
    done = row(job.id)
    assert done.state == "SUCCESS" and done.attempt == 1
    assert done.started_at and done.finished_at and not done.cancel_requested
    assert done.lease_token is None and done.error is None
    assert done.result_summary == {"files": 1}


def test_a09_r01_running_to_retrying_to_running_to_success(
    user: Any, fake_clock: FakeClock, no_jitter: None
) -> None:
    """A09-R01: RUNNING->RETRYING (retryable error), RETRYING->RUNNING after next_attempt_at."""

    def handler(ctx: JobContext) -> Done:
        if ctx.attempt == 1:
            raise app_error("EXTERNAL_SERVICE_ERROR", 502, True)
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    waiting = row(job.id)
    assert waiting.state == "RETRYING" and waiting.attempt == 1
    assert waiting.error and waiting.error["retryable"] is True
    assert waiting.next_attempt_at is not None
    assert run_once() == 0  # not due yet
    assert row(job.id).state == "RETRYING"
    fake_clock.advance(2.5)
    assert run_once() == 1
    assert row(job.id).state == "SUCCESS" and row(job.id).attempt == 2


def test_a09_r01_failed_then_retry_to_pending(user: Any, api: Client) -> None:
    """A09-R01/R05: RUNNING->FAILED, FAILED->PENDING by POST /retry (attempt reset)."""

    def handler(ctx: JobContext) -> Done:
        if row(ctx.job_id).error is None:
            raise app_error("VALIDATION_FAILED", 422, False)
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    failed = row(job.id)
    assert failed.state == "FAILED" and failed.attempt == 1 and failed.finished_at
    body = assert_matches(api.get(f"/api/v1/jobs/{job.id}"), "Job.json")
    assert body["allowed_actions"] == ["RETRY"] and body["retryable"] is True
    assert body["error"]["code"] == "VALIDATION_FAILED"

    body = assert_matches(_post(api, f"/api/v1/jobs/{job.id}/retry"), "Job.json", 202)
    assert body["state"] == "PENDING" and body["attempt"] == 0
    assert body["finished_at"] is None and body["allowed_actions"] == ["CANCEL"]
    run_once()
    assert row(job.id).state == "SUCCESS"


def test_a09_r01_needs_review_to_pending_via_resolve(user: Any, api: Client) -> None:
    """A09-R01: RUNNING->REVIEW_REQUIRED, REVIEW_REQUIRED->PENDING (resolve), resolution seen."""
    resolutions: list[Any] = []

    def handler(ctx: JobContext) -> Done | NeedsReview:
        if ctx.resolution is None:
            return NeedsReview(
                "EXTERNAL_MODIFIED",
                ("KEEP_MINE", "ACCEPT_REMOTE"),
                "Drive의 파일이 바뀌었습니다.",
                {"remote_hash": "a" * 64},
            )
        resolutions.append(ctx.resolution)
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    body = assert_matches(api.get(f"/api/v1/jobs/{job.id}"), "Job.json")
    assert body["state"] == "REVIEW_REQUIRED"
    assert body["review"]["options"] == ["KEEP_MINE", "ACCEPT_REMOTE", "ABORT"]
    assert body["allowed_actions"] == ["RESOLVE", "CANCEL"] and body["retryable"] is False
    assert body["review"]["details"] == {"remote_hash": "a" * 64}

    payload = {
        "decision": "KEEP_MINE",
        "review_token": body["review"]["token"],
        "idempotency_key": str(uuid.uuid4()),
    }
    resp = assert_matches(_post(api, f"/api/v1/jobs/{job.id}/resolve", payload), "Job.json", 202)
    assert resp["state"] == "PENDING" and resp["attempt"] == 0 and "review" not in resp
    assert row(job.id).resolution["decision"] == "KEEP_MINE"  # type: ignore[index]
    run_once()
    assert row(job.id).state == "SUCCESS"
    assert len(resolutions) == 1
    assert resolutions[0].decision == "KEEP_MINE" and resolutions[0].resolved_by == user.pk


def test_a09_r01_review_abort_goes_to_cancelled(user: Any, api: Client) -> None:
    """A09-R01: REVIEW_REQUIRED->CANCELLED by resolve ABORT (Core handles ABORT itself)."""
    register("DRIVE_SYNC", lambda ctx: NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다."))
    job = enqueue(user, drive_request())
    run_once()
    review = row(job.id).review
    assert review is not None and review["options"] == ["KEEP_MINE", "ABORT"]
    payload = {
        "decision": "ABORT",
        "review_token": review["token"],
        "idempotency_key": str(uuid.uuid4()),
    }
    resp = assert_matches(_post(api, f"/api/v1/jobs/{job.id}/resolve", payload), "Job.json", 202)
    assert resp["state"] == "CANCELLED" and resp["finished_at"] and "review" not in resp
    assert row(job.id).attempt == 1  # handler never ran again


def test_a09_r01_cancel_from_pending_retrying_and_review(
    user: Any, api: Client, fake_clock: FakeClock
) -> None:
    """A09-R01: PENDING/RETRYING/REVIEW_REQUIRED become CANCELLED at once on cancel."""

    def handler(ctx: JobContext) -> Done | NeedsReview:
        kind = row(ctx.job_id).request["kind"]
        if kind == "GITHUB_PUBLISH":
            raise app_error("RATE_LIMITED", 429, True)
        return NeedsReview("OUTCOME_UNKNOWN", ("RETRY",), "결과를 알 수 없습니다.")

    register("GITHUB_PUBLISH", handler)
    register("POST_DELETE", handler)

    pending = enqueue(user, _publish_request())
    body = assert_matches(_post(api, f"/api/v1/jobs/{pending.id}/cancel"), "Job.json")
    assert body["state"] == "CANCELLED" and body["finished_at"]
    assert run_once() == 0  # a cancelled job is never run

    retrying = enqueue(user, _publish_request())
    run_once()
    assert row(retrying.id).state == "RETRYING"
    body = assert_matches(_post(api, f"/api/v1/jobs/{retrying.id}/cancel"), "Job.json")
    assert body["state"] == "CANCELLED"
    fake_clock.advance(7200)
    assert run_once() == 0

    review = enqueue(user, drive_request(kind="POST_DELETE"))
    run_once()
    assert row(review.id).state == "REVIEW_REQUIRED"
    body = assert_matches(_post(api, f"/api/v1/jobs/{review.id}/cancel"), "Job.json")
    assert body["state"] == "CANCELLED" and "review" not in body


def _publish_request() -> interfaces.JobRequestData:
    return interfaces.JobRequestData(
        kind="GITHUB_PUBLISH",
        idempotency_key=uuid.uuid4(),
        post_id=uuid.uuid4(),
        revision=2,
        destination_id="repo-1",
        approved_preview_hash="b" * 64,
    )


def test_a09_r01_cancel_while_running_stops_at_safe_point(user: Any, api: Client) -> None:
    """A09-R01: RUNNING->CANCELLED: response shows RUNNING + cancel_requested, handler stops."""
    gate = Gate()
    reached: list[str] = []

    def handler(ctx: JobContext) -> Done:
        ctx.checkpoint("step_one", {"n": 1})
        gate.block()
        ctx.check_cancelled()
        reached.append("after_check")  # must not happen
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()
    body = assert_matches(_post(api, f"/api/v1/jobs/{job.id}/cancel"), "Job.json")
    assert body["state"] == "RUNNING" and body["cancel_requested"] is True
    assert body["allowed_actions"] == ["CANCEL"]
    gate.release.set()
    thread.join(10)
    final = assert_matches(api.get(f"/api/v1/jobs/{job.id}"), "Job.json")
    assert final["state"] == "CANCELLED" and final["cancel_requested"] is False
    assert reached == []
    # external effects already made are not rolled back: the checkpoint stays
    assert [s["name"] for s in final["steps"]] == ["step_one"]


def test_a09_r01_cancel_requested_but_handler_finishes_is_success(user: Any, api: Client) -> None:
    """A09-R01: a handler that never reaches check_cancelled() completes; flag is cleared."""
    gate = Gate()

    def handler(ctx: JobContext) -> Done:
        gate.block()
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()
    _post(api, f"/api/v1/jobs/{job.id}/cancel")
    gate.release.set()
    thread.join(10)
    final = assert_matches(api.get(f"/api/v1/jobs/{job.id}"), "Job.json")
    assert final["state"] == "SUCCESS" and final["cancel_requested"] is False


def test_a09_r01_cancel_requested_turns_retry_into_cancel(user: Any, api: Client) -> None:
    """Cancel wins over an automatic retry or a review request of the run being cancelled."""
    gate = Gate()

    def handler(ctx: JobContext) -> Done | NeedsReview:
        gate.block()
        if row(ctx.job_id).kind == "DRIVE_SYNC":
            raise app_error("RATE_LIMITED", 429, True)
        return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")

    register("DRIVE_SYNC", handler)
    register("POST_DELETE", handler)
    for kind in ("DRIVE_SYNC", "POST_DELETE"):
        gate.entered.clear()
        gate.release.clear()
        job = enqueue(user, drive_request(kind=kind))
        thread = run_in_thread(lambda: run_once())
        gate.wait_inside()
        _post(api, f"/api/v1/jobs/{job.id}/cancel")
        gate.release.set()
        thread.join(10)
        assert row(job.id).state == "CANCELLED", kind


@pytest.mark.parametrize("state", ["SUCCESS", "CANCELLED"])
def test_a09_r01_terminal_states_reject_every_action(user: Any, api: Client, state: str) -> None:
    """A09-R01/R04: SUCCESS and CANCELLED are final: retry/cancel/resolve -> 409 INVALID_STATE."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    if state == "SUCCESS":
        run_once()
    else:
        _post(api, f"/api/v1/jobs/{job.id}/cancel")
    for action, body in (
        ("retry", None),
        ("cancel", None),
        (
            "resolve",
            {
                "decision": "RETRY",
                "review_token": "t" * 20,
                "idempotency_key": str(uuid.uuid4()),
            },
        ),
    ):
        resp = _post(api, f"/api/v1/jobs/{job.id}/{action}", body)
        err = assert_error_body(resp, "A09_INVALID_STATE", 409)
        assert err["details"] == {"state": state, "allowed_actions": []}
        assert err["retryable"] is False
    assert row(job.id).state == state


def test_a09_r01_invalid_actions_per_state(user: Any, api: Client) -> None:
    """A09-R01/R04: retry only FAILED; resolve only REVIEW_REQUIRED; cancel not FAILED."""
    register("DRIVE_SYNC", lambda ctx: Done())
    register(
        "POST_DELETE", lambda ctx: (_ for _ in ()).throw(app_error("PERMISSION_DENIED", 403, False))
    )
    pending = enqueue(user, drive_request())
    resp = _post(api, f"/api/v1/jobs/{pending.id}/retry")
    err = assert_error_body(resp, "A09_INVALID_STATE", 409)
    assert err["details"] == {"state": "PENDING", "allowed_actions": ["CANCEL"]}
    payload = {"decision": "RETRY", "review_token": "x" * 20, "idempotency_key": str(uuid.uuid4())}
    assert_error_body(
        _post(api, f"/api/v1/jobs/{pending.id}/resolve", payload), "A09_INVALID_STATE", 409
    )

    failed = enqueue(user, drive_request(kind="POST_DELETE"))
    run_once()
    assert row(failed.id).state == "FAILED"
    err = assert_error_body(
        _post(api, f"/api/v1/jobs/{failed.id}/cancel"), "A09_INVALID_STATE", 409
    )
    assert err["details"]["allowed_actions"] == ["RETRY"]
    assert_error_body(
        _post(api, f"/api/v1/jobs/{failed.id}/resolve", payload), "A09_INVALID_STATE", 409
    )


def test_a09_r01_no_handler_leaves_job_pending(user: Any) -> None:
    """A worker without a handler for a kind never claims it (safe documented behaviour)."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    interfaces._HANDLERS.pop("DRIVE_SYNC")  # a worker started without that module's handler
    assert run_once() == 0
    assert row(job.id).state == "PENDING" and row(job.id).attempt == 0


def test_a09_r01_bad_handler_result_fails_with_internal_error(user: Any) -> None:
    """A handler returning neither Done nor NeedsReview is a bug: FAILED INTERNAL_ERROR."""
    register("DRIVE_SYNC", lambda ctx: None)  # type: ignore[arg-type]
    register("POST_DELETE", lambda ctx: Done({"big": "x" * 9000}))
    kinds: list[JobKind] = ["DRIVE_SYNC", "POST_DELETE"]
    for kind in kinds:
        job = enqueue(user, drive_request(kind=kind))
        run_once()
        failed = row(job.id)
        assert failed.state == "FAILED" and failed.error
        assert failed.error["code"] == "INTERNAL_ERROR"


def test_a09_r01_graceful_stop_claims_nothing(user: Any) -> None:
    """SIGTERM semantics: after request_stop the loop claims no new job."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    worker = make_worker()
    worker.request_stop()
    assert worker.run() == 0
    assert row(job.id).state == "PENDING"

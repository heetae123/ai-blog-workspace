"""A09-R04 and the HTTP contract: /jobs endpoints, owner isolation, auth, CSRF, schemas."""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest
from django.db import transaction
from django.middleware.csrf import get_token
from django.test import Client, RequestFactory

from apps.jobs import interfaces
from apps.jobs.interfaces import Done, JobContext, NeedsReview
from apps.jobs.models import Job
from shared.errors import AppError, ErrorCode
from tests.a09.support import (
    app_error,
    drive_request,
    enqueue,
    register,
    row,
    run_once,
)
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)

JOBS = "/api/v1/jobs"


def post(client: Client, path: str, body: Any = None, **extra: Any) -> Any:
    return client.post(path, data=json.dumps(body or {}), content_type="application/json", **extra)


def drive_body(
    post_id: uuid.UUID | None = None, key: uuid.UUID | None = None, **kw: Any
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "DRIVE_SYNC",
        "idempotency_key": str(key or uuid.uuid4()),
        "post_id": str(post_id or uuid.uuid4()),
        "revision": 4,
    }
    body.update(kw)
    return body


def publish_body(**kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "GITHUB_PUBLISH",
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
        "revision": 2,
        "destination_id": "repo-1",
        "approved_preview_hash": "a" * 64,
        "approved_asset_ids": [],
    }
    body.update(kw)
    return body


def unpublish_body(**kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "GITHUB_UNPUBLISH",
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
        "destination_id": "repo-1",
        "approved_paths": ["posts/a.md"],
    }
    body.update(kw)
    return body


def review_handler(ctx: JobContext) -> Done | NeedsReview:
    return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")


def fail_handler(ctx: JobContext) -> Done:
    raise app_error("VALIDATION_FAILED", 422, False)


# --- POST /jobs ---------------------------------------------------------------------------


def test_a09_r01_post_jobs_accepts_and_validates_schema(user: Any, api: Client) -> None:
    """A09-R01: POST /jobs -> 202 Job (not completion), stored per contract."""
    register("DRIVE_SYNC", lambda ctx: Done())
    body = drive_body()
    resp = post(api, JOBS, body, HTTP_X_TRACE_ID="trace-abc-12345")
    job = assert_matches(resp, "Job.json", 202)
    assert job["state"] == "PENDING" and job["attempt"] == 0 and job["max_attempts"] == 5
    assert job["kind"] == "DRIVE_SYNC" and job["post_id"] == body["post_id"]
    assert job["revision"] == 4
    assert job["owner_id"] == str(user.pk) and job["allowed_actions"] == ["CANCEL"]
    assert job["retryable"] is False and job["cancel_requested"] is False
    assert job["started_at"] is None and job["finished_at"] is None
    assert job["trace_id"] == "trace-abc-12345" == resp["X-Trace-Id"]
    assert Job.objects.count() == 1


def test_a09_r01_post_jobs_idempotent_replay_and_conflict(api: Client) -> None:
    """A09-R01: same key + same body -> same Job; same key + other body -> 409 DUPLICATE_REQUEST."""
    register("DRIVE_SYNC", lambda ctx: Done())
    body = drive_body()
    first = assert_matches(post(api, JOBS, body), "Job.json", 202)
    again = assert_matches(post(api, JOBS, body), "Job.json", 202)
    assert first["id"] == again["id"] and Job.objects.count() == 1
    changed = dict(body, revision=5)
    assert_error_body(post(api, JOBS, changed), "DUPLICATE_REQUEST", 409)
    assert Job.objects.count() == 1
    run_once()  # replay after the job finished returns its current state
    done = assert_matches(post(api, JOBS, body), "Job.json", 202)
    assert done["state"] == "SUCCESS"


def test_a09_r01_post_jobs_replay_ignores_list_order(api: Client) -> None:
    """The replay hash is over the normalised request (list order does not matter)."""
    register("GITHUB_PUBLISH", lambda ctx: Done())
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    body = publish_body(approved_asset_ids=[a, b])
    first = assert_matches(post(api, JOBS, body), "Job.json", 202)
    second = assert_matches(post(api, JOBS, dict(body, approved_asset_ids=[b, a])), "Job.json", 202)
    assert first["id"] == second["id"]


@pytest.mark.parametrize("kind", ["ASSET_UPLOAD", "VERSION_RESTORE", "VERSION_PRESERVE"])
def test_a09_r01_internal_only_kinds_rejected(api: Client, kind: str) -> None:
    """A09-R01: ASSET_UPLOAD/VERSION_RESTORE/VERSION_PRESERVE are 422 NOT_CLIENT_REQUESTABLE."""
    body = {
        "kind": kind,
        "idempotency_key": str(uuid.uuid4()),
        "post_id": str(uuid.uuid4()),
        "revision": 1,
        "asset_id": str(uuid.uuid4()),
    }
    # without a registered handler
    assert_error_body(post(api, JOBS, body), "A09_KIND_NOT_CLIENT_REQUESTABLE", 422)
    # and with a handler (even one registered client_requestable=True): the entry-point table wins
    interfaces.register_handler(kind, lambda ctx: Done(), client_requestable=True)  # type: ignore[arg-type]
    body["idempotency_key"] = str(uuid.uuid4())
    assert_error_body(post(api, JOBS, body), "A09_KIND_NOT_CLIENT_REQUESTABLE", 422)
    assert Job.objects.count() == 0


def test_a09_r01_handler_not_registered_is_kind_not_available(api: Client) -> None:
    """A09-R01: a requestable kind without an executor -> 422 A09_KIND_NOT_AVAILABLE."""
    for body in (drive_body(), publish_body(), unpublish_body(), drive_body(kind="POST_DELETE")):
        err = assert_error_body(post(api, JOBS, body), "A09_KIND_NOT_AVAILABLE", 422)
        assert err["retryable"] is False
    assert Job.objects.count() == 0


def test_a09_r01_handler_registered_without_client_flag_is_rejected(api: Client) -> None:
    """A registration with client_requestable=False keeps POST /jobs closed for that kind."""
    register("DRIVE_SYNC", lambda ctx: Done(), client_requestable=False)
    assert_error_body(post(api, JOBS, drive_body()), "A09_KIND_NOT_CLIENT_REQUESTABLE", 422)


def _noop_request(**kw: Any) -> dict[str, Any]:
    return {"kind": "DRIVE_SYNC", "idempotency_key": str(uuid.uuid4()), **kw}


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        ({"kind": "DRIVE_SYNC", "idempotency_key": "x"}, ["idempotency_key"]),
        ({"idempotency_key": str(uuid.uuid4())}, ["kind"]),
        ({"kind": "NOPE", "idempotency_key": str(uuid.uuid4())}, ["kind"]),
        (_noop_request(), ["post_id", "revision"]),
        (_noop_request(post_id=str(uuid.uuid4()), revision=-1), ["revision"]),
        (_noop_request(post_id=str(uuid.uuid4()), revision=1, surprise=1), ["surprise"]),
        (publish_body(approved_preview_hash="XYZ"), ["approved_preview_hash"]),
        (publish_body(destination_id=""), ["destination_id"]),
        (publish_body(content_hash="short"), ["content_hash"]),
        (
            {k: v for k, v in publish_body().items() if k != "approved_asset_ids"},
            ["approved_asset_ids"],
        ),
        (
            {k: v for k, v in publish_body().items() if k != "approved_preview_hash"},
            ["approved_preview_hash"],
        ),
        ({k: v for k, v in unpublish_body().items() if k != "approved_paths"}, ["approved_paths"]),
        (unpublish_body(approved_paths=[]), ["approved_paths"]),
        (unpublish_body(approved_paths=["a", "a"]), ["approved_paths"]),
        ({k: v for k, v in unpublish_body().items() if k != "post_id"}, ["post_id"]),
        ({k: v for k, v in unpublish_body().items() if k != "destination_id"}, ["destination_id"]),
    ],
)
def test_a09_r01_post_jobs_validation_errors(
    api: Client, body: dict[str, Any], fields: list[str]
) -> None:
    """A09-R01: required field combinations per kind (MODULE_CONTRACTS 4) -> 422 with fields."""
    for kind in ("DRIVE_SYNC", "GITHUB_PUBLISH", "GITHUB_UNPUBLISH"):
        register(kind, lambda ctx: Done())
    err = assert_error_body(post(api, JOBS, body), "VALIDATION_FAILED", 422)
    assert set(fields) <= set(err["details"]["fields"]), err
    assert Job.objects.count() == 0


def test_a09_r01_unpublish_delete_publish_store_their_fields(api: Client) -> None:
    """A09-R01: GITHUB_UNPUBLISH/POST_DELETE/GITHUB_PUBLISH are accepted and keep their fields."""
    for kind in ("GITHUB_UNPUBLISH", "POST_DELETE", "GITHUB_PUBLISH"):
        register(kind, lambda ctx: Done())
    unpub = assert_matches(post(api, JOBS, unpublish_body()), "Job.json", 202)
    assert unpub["destination_id"] == "repo-1" and "revision" not in unpub
    delete = assert_matches(post(api, JOBS, drive_body(kind="POST_DELETE")), "Job.json", 202)
    assert delete["kind"] == "POST_DELETE"
    published = assert_matches(post(api, JOBS, publish_body()), "Job.json", 202)
    assert published["kind"] == "GITHUB_PUBLISH"
    stored = Job.objects.get(id=published["id"])
    assert stored.request["approved_preview_hash"] == "a" * 64
    assert Job.objects.get(id=unpub["id"]).request["approved_paths"] == ["posts/a.md"]


def test_a09_r01_module_validator_runs_and_blocks_insert(api: Client, user: Any) -> None:
    """The registered validate(request, owner_id) is called; its AppError aborts the enqueue."""
    seen: list[tuple[Any, Any]] = []

    def validate(request: interfaces.JobRequestData, owner_id: uuid.UUID) -> None:
        seen.append((request.post_id, owner_id))
        raise AppError.from_code(ErrorCode.NOT_FOUND)

    register("DRIVE_SYNC", lambda ctx: Done(), validate=validate)
    body = drive_body()
    assert_error_body(post(api, JOBS, body), "NOT_FOUND", 404)
    assert seen == [(uuid.UUID(body["post_id"]), user.pk)]
    assert Job.objects.count() == 0


def test_a09_r01_malformed_json_is_400(api: Client) -> None:
    """A09-R01: unparsable body -> 400 MALFORMED_REQUEST; wrong media type -> 415."""
    resp = api.post(JOBS, data="{nope", content_type="application/json")
    assert_error_body(resp, "MALFORMED_REQUEST", 400)
    resp = api.post(JOBS, data="a=b", content_type="application/x-www-form-urlencoded")
    assert_error_body(resp, "UNSUPPORTED_MEDIA_TYPE", 415)


def test_a09_r01_register_handler_rules() -> None:
    """register_handler: duplicate kinds and bad arguments are configuration errors."""
    from django.core.exceptions import ImproperlyConfigured

    register("DRIVE_SYNC", lambda ctx: Done())
    with pytest.raises(ImproperlyConfigured):
        interfaces.register_handler("DRIVE_SYNC", lambda ctx: Done())
    with pytest.raises(ImproperlyConfigured):
        interfaces.register_handler("NOPE", lambda ctx: Done())  # type: ignore[arg-type]
    with pytest.raises(ImproperlyConfigured):
        interfaces.register_handler("POST_DELETE", lambda ctx: Done(), max_attempts=0)


def test_a09_r01_enqueue_joins_callers_transaction(user: Any) -> None:
    """enqueue inserts inside the caller's transaction: a rollback removes the job."""
    register("ASSET_UPLOAD", lambda ctx: Done())
    request = interfaces.JobRequestData(
        kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=uuid.uuid4()
    )

    class Boom(Exception):
        pass

    with pytest.raises(Boom), transaction.atomic():
        interfaces.enqueue(request, owner_id=user.pk)
        assert Job.objects.count() == 1
        raise Boom
    assert Job.objects.count() == 0
    interfaces.enqueue(request, owner_id=user.pk)
    assert Job.objects.count() == 1


def test_a09_r01_enqueue_origin_rules(user: Any) -> None:
    """enqueue(origin=client) enforces the entry-point table; internal origin does not."""
    register("ASSET_UPLOAD", lambda ctx: Done())
    asset = interfaces.JobRequestData(
        kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=uuid.uuid4()
    )
    with pytest.raises(AppError) as exc:
        interfaces.enqueue(asset, owner_id=user.pk, origin="client")
    assert exc.value.code == "A09_KIND_NOT_CLIENT_REQUESTABLE"
    interfaces.enqueue(asset, owner_id=user.pk)  # internal origin is fine
    missing = interfaces.JobRequestData(kind="DRIVE_SYNC", idempotency_key=uuid.uuid4())
    with pytest.raises(AppError) as exc:
        interfaces.enqueue(missing, owner_id=user.pk)
    assert exc.value.code == "A09_KIND_NOT_AVAILABLE"


# --- GET /jobs, /jobs/{id}, /jobs/summary -------------------------------------------------


def test_a09_r04_list_pagination_filters_and_order(user: Any, api: Client) -> None:
    """A09-R04: GET /jobs newest first, cursor/limit, state/kind/post_id filters."""
    register("DRIVE_SYNC", lambda ctx: Done())
    register("POST_DELETE", fail_handler)
    post_id = uuid.uuid4()
    ids = [enqueue(user, drive_request(post_id, revision=i)).id for i in range(5)]
    deleted = enqueue(user, drive_request(kind="POST_DELETE"))
    run_once()

    page1 = assert_matches(api.get(JOBS, {"limit": 3}), "JobPage.json")
    assert len(page1["items"]) == 3 and page1["next_cursor"]
    assert page1["items"][0]["id"] == str(deleted.id)
    page2 = assert_matches(
        api.get(JOBS, {"limit": 3, "cursor": page1["next_cursor"]}), "JobPage.json"
    )
    assert len(page2["items"]) == 3 and page2["next_cursor"] is None
    seen = [i["id"] for i in page1["items"] + page2["items"]]
    assert seen == [str(deleted.id)] + [str(i) for i in reversed(ids)]

    only_failed = assert_matches(api.get(JOBS, {"state": "FAILED"}), "JobPage.json")
    assert [i["id"] for i in only_failed["items"]] == [str(deleted.id)]
    only_kind = assert_matches(api.get(JOBS, {"kind": "DRIVE_SYNC"}), "JobPage.json")
    assert len(only_kind["items"]) == 5
    by_post = assert_matches(api.get(JOBS, {"post_id": str(post_id)}), "JobPage.json")
    assert len(by_post["items"]) == 5
    empty = assert_matches(api.get(JOBS, {"state": "REVIEW_REQUIRED"}), "JobPage.json")
    assert empty == {"items": [], "next_cursor": None}


@pytest.mark.parametrize(
    "query",
    [
        {"limit": 0},
        {"limit": 101},
        {"limit": "abc"},
        {"state": "NOPE"},
        {"kind": "NOPE"},
        {"scope": "everyone"},
        {"post_id": "not-a-uuid"},
        {"cursor": "!!!"},
    ],
)
def test_a09_r04_list_rejects_bad_query(api: Client, query: dict[str, Any]) -> None:
    """A09-R04: invalid query parameters -> 422 VALIDATION_FAILED."""
    assert_error_body(api.get(JOBS, query), "VALIDATION_FAILED", 422)


def test_a09_r04_scope_all_is_admin_only(user: Any, other: Any, admin: Any, api: Client) -> None:
    """A09-R04: scope=all -> 403 for users; an ADMIN sees every owner's jobs (no content)."""
    register("DRIVE_SYNC", lambda ctx: Done())
    mine = enqueue(user, drive_request())
    theirs = enqueue(other, drive_request())
    assert_error_body(api.get(JOBS, {"scope": "all"}), "PERMISSION_DENIED", 403)
    admin_client = Client()
    admin_client.force_login(admin)
    page = assert_matches(admin_client.get(JOBS, {"scope": "all"}), "JobPage.json")
    assert {i["id"] for i in page["items"]} == {str(mine.id), str(theirs.id)}
    own = assert_matches(admin_client.get(JOBS), "JobPage.json")
    assert own["items"] == []  # default scope is mine


def test_a09_r04_list_breakdown_counts_and_scope(
    user: Any, other: Any, admin: Any, api: Client
) -> None:
    """GET /jobs?breakdown=1: per state/kind counts of the visible scope, first page only."""
    register("DRIVE_SYNC", lambda ctx: Done())
    register("POST_DELETE", fail_handler)
    for i in range(3):
        enqueue(user, drive_request(revision=i))
    enqueue(user, drive_request(kind="POST_DELETE"))
    enqueue(other, drive_request(revision=9))
    run_once()

    def table(body: dict[str, Any]) -> dict[tuple[str, str], int]:
        return {(r["state"], r["kind"]): r["count"] for r in body["breakdown"]}

    plain = assert_matches(api.get(JOBS), "JobPage.json")
    assert "breakdown" not in plain
    # Counts cover every job in scope, not just the requested page or filters.
    mine = api.get(JOBS, {"breakdown": "1", "limit": "1", "state": "FAILED"}).json()
    assert len(mine["items"]) == 1
    assert table(mine) == {("SUCCESS", "DRIVE_SYNC"): 3, ("FAILED", "POST_DELETE"): 1}
    # A cursor request never carries the breakdown.
    first = api.get(JOBS, {"limit": "1"}).json()
    paged = api.get(JOBS, {"breakdown": "1", "limit": "1", "cursor": first["next_cursor"]}).json()
    assert "breakdown" not in paged
    # Any other value than "1" is ignored.
    assert "breakdown" not in api.get(JOBS, {"breakdown": "true"}).json()
    # USER scope=all is still forbidden; ADMIN sees all owners and mine stays own-only.
    assert_error_body(api.get(JOBS, {"breakdown": "1", "scope": "all"}), "PERMISSION_DENIED", 403)
    admin_client = Client()
    admin_client.force_login(admin)
    everyone = admin_client.get(JOBS, {"breakdown": "1", "scope": "all"}).json()
    assert sum(r["count"] for r in everyone["breakdown"]) == 5
    assert admin_client.get(JOBS, {"breakdown": "1"}).json()["breakdown"] == []
    # post_id narrows the scope.
    post_id = uuid.uuid4()
    enqueue(user, drive_request(post_id, revision=77))
    scoped = api.get(JOBS, {"breakdown": "1", "post_id": str(post_id)}).json()
    assert table(scoped) == {("PENDING", "DRIVE_SYNC"): 1}


def test_a09_r04_summary_counts(user: Any, other: Any, api: Client) -> None:
    """A09-R04: GET /jobs/summary counts the caller's jobs only."""

    def handler(ctx: JobContext) -> Done | NeedsReview:
        rev = ctx.request.revision
        if rev == 1:
            raise app_error("VALIDATION_FAILED", 422, False)
        if rev == 2:
            return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")
        return Done()

    register("DRIVE_SYNC", handler)
    enqueue(user, drive_request(revision=1))  # -> FAILED
    enqueue(user, drive_request(revision=2))  # -> REVIEW_REQUIRED
    enqueue(user, drive_request(revision=3))  # -> SUCCESS
    run_once()
    enqueue(user, drive_request(revision=9))  # PENDING
    enqueue(user, drive_request(revision=9))  # PENDING
    enqueue(other, drive_request(revision=1))  # someone else's, pending
    summary = assert_matches(api.get(f"{JOBS}/summary"), "JobSummary.json")
    assert (summary["active"], summary["failed"], summary["review_required"]) == (2, 1, 1)
    other_client = Client()
    other_client.force_login(other)
    theirs = assert_matches(other_client.get(f"{JOBS}/summary"), "JobSummary.json")
    assert (theirs["active"], theirs["failed"], theirs["review_required"]) == (1, 0, 0)


def test_a09_r04_summary_failed_only_within_retention(
    user: Any, api: Client, fake_clock: Any
) -> None:
    """A09-R04: FAILED older than the 90-day window is not counted."""
    register("DRIVE_SYNC", fail_handler)
    enqueue(user, drive_request())
    run_once()
    assert assert_matches(api.get(f"{JOBS}/summary"), "JobSummary.json")["failed"] == 1
    fake_clock.advance(days=91)
    assert assert_matches(api.get(f"{JOBS}/summary"), "JobSummary.json")["failed"] == 0


# --- owner isolation and permissions (A09-R04) ----------------------------------------------


def test_a09_r04_other_users_job_is_404_everywhere(user: Any, other: Any) -> None:
    """A09-R04: user B cannot see or act on user A's job: 404 NOT_FOUND on every operation."""
    register("DRIVE_SYNC", review_handler)
    job = enqueue(user, drive_request())
    run_once()
    token = row(job.id).review["token"]  # type: ignore[index]
    intruder = Client()
    intruder.force_login(other)
    assert_error_body(intruder.get(f"{JOBS}/{job.id}"), "NOT_FOUND", 404)
    assert_error_body(post(intruder, f"{JOBS}/{job.id}/retry"), "NOT_FOUND", 404)
    assert_error_body(post(intruder, f"{JOBS}/{job.id}/cancel"), "NOT_FOUND", 404)
    resolve_body = {
        "decision": "ABORT",
        "review_token": token,
        "idempotency_key": str(uuid.uuid4()),
    }
    assert_error_body(post(intruder, f"{JOBS}/{job.id}/resolve", resolve_body), "NOT_FOUND", 404)
    assert assert_matches(intruder.get(JOBS), "JobPage.json")["items"] == []
    assert row(job.id).state == "REVIEW_REQUIRED"  # untouched
    # same response as for a job that does not exist (no existence leak)
    assert_error_body(intruder.get(f"{JOBS}/{uuid.uuid4()}"), "NOT_FOUND", 404)
    for fn in (interfaces.get_job, interfaces.retry, interfaces.cancel):
        with pytest.raises(AppError) as exc:
            fn(job.id, actor_id=other.pk)
        assert exc.value.code == "NOT_FOUND"


def test_a09_r04_admin_reads_but_cannot_act_on_others_jobs(user: Any, admin: Any) -> None:
    """A09-R04: ADMIN may read any job; retry/cancel/resolve stay owner-only (403)."""
    register("DRIVE_SYNC", review_handler)
    job = enqueue(user, drive_request())
    run_once()
    token = row(job.id).review["token"]  # type: ignore[index]
    boss = Client()
    boss.force_login(admin)
    body = assert_matches(boss.get(f"{JOBS}/{job.id}"), "Job.json")
    assert body["allowed_actions"] == [] and body["retryable"] is False
    assert_error_body(post(boss, f"{JOBS}/{job.id}/cancel"), "PERMISSION_DENIED", 403)
    assert_error_body(post(boss, f"{JOBS}/{job.id}/retry"), "PERMISSION_DENIED", 403)
    resolve_body = {
        "decision": "ABORT",
        "review_token": token,
        "idempotency_key": str(uuid.uuid4()),
    }
    assert_error_body(
        post(boss, f"{JOBS}/{job.id}/resolve", resolve_body), "PERMISSION_DENIED", 403
    )
    assert row(job.id).state == "REVIEW_REQUIRED"


def test_a09_r04_idempotency_key_of_another_user_does_not_collide(
    user: Any, other: Any, api: Client
) -> None:
    """A09-R04: user B sending A's idempotency key gets a separate job, never A's."""
    register("DRIVE_SYNC", lambda ctx: Done())
    body = drive_body()
    mine = assert_matches(post(api, JOBS, body), "Job.json", 202)
    b_client = Client()
    b_client.force_login(other)
    theirs = assert_matches(post(b_client, JOBS, body), "Job.json", 202)
    assert theirs["id"] != mine["id"] and theirs["owner_id"] == str(other.pk)


def test_a09_r04_unauthenticated_is_401(user: Any) -> None:
    """A09-R04: every endpoint answers 401 AUTH_REQUIRED without a session."""
    anonymous = Client()
    some = uuid.uuid4()
    for path in (JOBS, f"{JOBS}/summary", f"{JOBS}/{some}"):
        assert_error_body(anonymous.get(path), "AUTH_REQUIRED", 401)
    for path in (JOBS, f"{JOBS}/{some}/retry", f"{JOBS}/{some}/cancel", f"{JOBS}/{some}/resolve"):
        assert_error_body(post(anonymous, path), "AUTH_REQUIRED", 401)


def test_a09_r04_csrf_required_for_unsafe_methods(user: Any) -> None:
    """A09-R04: POSTs without the CSRF header -> 403 CSRF_FAILED; with it they work."""
    register("DRIVE_SYNC", lambda ctx: Done())
    strict = Client(enforce_csrf_checks=True)
    strict.force_login(user)
    some = uuid.uuid4()
    for path in (JOBS, f"{JOBS}/{some}/retry", f"{JOBS}/{some}/cancel", f"{JOBS}/{some}/resolve"):
        assert_error_body(post(strict, path, drive_body()), "CSRF_FAILED", 403)
    assert Job.objects.count() == 0
    assert_matches(strict.get(JOBS), "JobPage.json")  # GET needs no token
    token = get_token(RequestFactory().get("/"))
    strict.cookies["aibw_test_csrftoken"] = token
    resp = post(strict, JOBS, drive_body(), HTTP_X_CSRFTOKEN=token)
    assert_matches(resp, "Job.json", 202)


# --- resolve ---------------------------------------------------------------------------------


def _review_job(user: Any) -> interfaces.JobView:
    def handler(ctx: JobContext) -> Done | NeedsReview:
        if ctx.resolution:
            return Done()
        return NeedsReview("EXTERNAL_MODIFIED", ("KEEP_MINE", "ACCEPT_REMOTE"), "바뀌었습니다.")

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    return job


def test_a09_r04_resolve_stale_token_and_disallowed_decision(user: Any, api: Client) -> None:
    """A09-R04: wrong token -> 409 A09_REVIEW_STALE; decision outside options -> 422."""
    job = _review_job(user)
    token = row(job.id).review["token"]  # type: ignore[index]
    key = str(uuid.uuid4())
    stale = {"decision": "KEEP_MINE", "review_token": "z" * 32, "idempotency_key": key}
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", stale), "A09_REVIEW_STALE", 409)
    bad = {"decision": "RETRY", "review_token": token, "idempotency_key": str(uuid.uuid4())}
    err = assert_error_body(
        post(api, f"{JOBS}/{job.id}/resolve", bad), "A09_DECISION_NOT_ALLOWED", 422
    )
    assert err["details"]["options"] == ["KEEP_MINE", "ACCEPT_REMOTE", "ABORT"]
    assert row(job.id).state == "REVIEW_REQUIRED"
    short = {"decision": "KEEP_MINE", "review_token": "short", "idempotency_key": key}
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", short), "VALIDATION_FAILED", 422)
    nokey = {"decision": "KEEP_MINE", "review_token": token}
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", nokey), "VALIDATION_FAILED", 422)
    unknown = {"decision": "KEEP_MINE", "review_token": token, "idempotency_key": key, "x": 1}
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", unknown), "VALIDATION_FAILED", 422)


def test_a09_r04_resolve_idempotent_replay(user: Any, api: Client) -> None:
    """A09-R04: same idempotency_key + same body returns the current Job; other body -> 409."""
    job = _review_job(user)
    token = row(job.id).review["token"]  # type: ignore[index]
    key = str(uuid.uuid4())
    body = {"decision": "ACCEPT_REMOTE", "review_token": token, "idempotency_key": key}
    first = assert_matches(post(api, f"{JOBS}/{job.id}/resolve", body), "Job.json", 202)
    assert first["state"] == "PENDING"
    run_once()
    replay = assert_matches(post(api, f"{JOBS}/{job.id}/resolve", body), "Job.json", 202)
    assert replay["state"] == "SUCCESS"  # current state, nothing re-applied
    assert row(job.id).attempt == 1
    other_body = dict(body, decision="KEEP_MINE")
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", other_body), "DUPLICATE_REQUEST", 409)
    fresh = dict(body, idempotency_key=str(uuid.uuid4()))  # new key, job no longer in review
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", fresh), "A09_INVALID_STATE", 409)


def test_a09_r04_review_token_regenerated_each_time(user: Any, api: Client) -> None:
    """A09-R04: each entry into REVIEW_REQUIRED mints a new token; the old one is stale."""
    register("DRIVE_SYNC", review_handler)
    job = enqueue(user, drive_request())
    run_once()
    first = row(job.id).review["token"]  # type: ignore[index]
    assert len(first) >= 16
    body = {"decision": "KEEP_MINE", "review_token": first, "idempotency_key": str(uuid.uuid4())}
    assert_matches(post(api, f"{JOBS}/{job.id}/resolve", body), "Job.json", 202)
    run_once()
    again = row(job.id)
    assert again.state == "REVIEW_REQUIRED" and again.review is not None
    assert again.review["token"] != first and again.resolution is None
    retry_body = dict(body, idempotency_key=str(uuid.uuid4()))
    assert_error_body(post(api, f"{JOBS}/{job.id}/resolve", retry_body), "A09_REVIEW_STALE", 409)


def test_a09_r04_abort_is_always_an_option(user: Any, api: Client) -> None:
    """ABORT is always an option, even when the handler does not list it."""
    register(
        "DRIVE_SYNC", lambda ctx: NeedsReview("OUTCOME_UNKNOWN", ("RETRY",), "알 수 없습니다.")
    )
    job = enqueue(user, drive_request())
    run_once()
    body = assert_matches(api.get(f"{JOBS}/{job.id}"), "Job.json")
    assert body["review"]["options"] == ["RETRY", "ABORT"]
    assert body["review"]["reason"] == "OUTCOME_UNKNOWN"
    assert body["review"]["message"] == "알 수 없습니다."


def test_a09_r04_bad_review_from_handler_fails_job(user: Any) -> None:
    """A handler returning an invalid NeedsReview is a bug: FAILED INTERNAL_ERROR."""
    register("DRIVE_SYNC", lambda ctx: NeedsReview("NOPE", ("RETRY",), "x"))  # type: ignore[arg-type]
    job = enqueue(user, drive_request())
    run_once()
    failed = row(job.id)
    assert failed.state == "FAILED" and (failed.error or {})["code"] == "INTERNAL_ERROR"


# --- trace id and logs ----------------------------------------------------------------------


def test_a09_r01_trace_id_flows_from_request_into_worker_logs(
    user: Any, api: Client, log_capture: list[dict[str, Any]]
) -> None:
    """The request's trace id is stored on the job and appears in worker and handler logs."""
    import logging

    handler_logger = logging.getLogger("apps.jobs.test_handler")

    def handler(ctx: JobContext) -> Done:
        handler_logger.info("inside_handler", extra={"action": "inside", "job_id": str(ctx.job_id)})
        assert ctx.trace_id == "trace-from-client-1"
        raise app_error("VALIDATION_FAILED", 422, False)

    register("DRIVE_SYNC", handler)
    body = assert_matches(
        post(api, JOBS, drive_body(), HTTP_X_TRACE_ID="trace-from-client-1"), "Job.json", 202
    )
    run_once()
    mine = [line for line in log_capture if line.get("job_id") == body["id"]]
    actions = {line["action"] for line in mine}
    assert {"job_claimed", "inside", "job_failed"} <= actions
    assert {line["trace_id"] for line in mine} == {"trace-from-client-1"}
    failed = assert_matches(api.get(f"{JOBS}/{body['id']}"), "Job.json")
    assert failed["error"]["trace_id"] == "trace-from-client-1"


def test_a09_r01_enqueue_trace_id_default_and_explicit(user: Any) -> None:
    """enqueue(trace_id=...) is stored; without one a fresh id is generated."""
    register("DRIVE_SYNC", lambda ctx: Done())
    explicit = enqueue(user, drive_request(), trace_id="explicit-trace-1")
    generated = enqueue(user, drive_request())
    assert explicit.trace_id == "explicit-trace-1"
    assert generated.trace_id and generated.trace_id != explicit.trace_id


def test_a09_r01_secrets_never_reach_job_logs(user: Any, log_capture: list[dict[str, Any]]) -> None:
    """Exceptions with secret-looking text are redacted by the shared formatter and never stored."""

    def handler(ctx: JobContext) -> Done:
        raise RuntimeError("token=sk-live-123456 failed")

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    run_once()
    assert "sk-live-123456" not in json.dumps(log_capture)
    assert "sk-live-123456" not in json.dumps(row(job.id).error)


# --- retention ---------------------------------------------------------------------------------


def test_a09_r01_retention_purges_old_finished_jobs_only(
    user: Any, fake_clock: Any, api: Client
) -> None:
    """SUCCESS/CANCELLED are deleted after 30 days, FAILED after 90, REVIEW/active never."""
    from apps.jobs import services
    from apps.jobs.models import JobStep

    def handler(ctx: JobContext) -> Done | NeedsReview:
        rev = ctx.request.revision
        if rev == 2:
            raise app_error("VALIDATION_FAILED", 422, False)
        if rev == 3:
            return NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌했습니다.")
        if rev == 4:
            ctx.checkpoint("only_step", {})
        return Done()

    register("DRIVE_SYNC", handler)
    ok = enqueue(user, drive_request(revision=1))
    failed = enqueue(user, drive_request(revision=2))
    review = enqueue(user, drive_request(revision=3))
    stepped = enqueue(user, drive_request(revision=4))
    cancelled = enqueue(user, drive_request(revision=9))
    post(api, f"{JOBS}/{cancelled.id}/cancel")
    run_once()
    pending = enqueue(user, drive_request(revision=5))
    assert row(ok.id).state == "SUCCESS"
    assert services.purge_expired() == 0  # nothing is old yet

    fake_clock.advance(days=29)
    assert services.purge_expired() == 0
    fake_clock.advance(days=2)  # day 31
    assert services.purge_expired() == 3  # ok, cancelled, stepped
    assert set(Job.objects.values_list("id", flat=True)) == {failed.id, review.id, pending.id}
    assert not JobStep.objects.filter(job_id=stepped.id).exists()

    fake_clock.advance(days=60)  # day 91
    assert services.purge_expired() == 1
    assert set(Job.objects.values_list("id", flat=True)) == {review.id, pending.id}
    fake_clock.advance(days=3650)
    assert services.purge_expired() == 0  # REVIEW_REQUIRED and active jobs are never purged


def test_a09_r01_worker_purges_on_start(user: Any, fake_clock: Any) -> None:
    """The worker runs the retention cleanup (once a day) during its loop."""
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    run_once()
    fake_clock.advance(days=31)
    run_once()  # new worker -> cleanup at start
    assert not Job.objects.filter(id=job.id).exists()

# ruff: noqa: F811 (pytest fixtures are imported from orch_support)
from __future__ import annotations

import json
from typing import Any

from apps.jobs.models import Job
from apps.posts.models import Post
from tests.a03.helpers import Api, create_post, doc_of, save
from tests.a05.helpers import run_jobs
from tests.a09.orch_support import (  # noqa: F401
    _db,
    _ports,
    api,
    delete_request,
    finish_delete,
    full_post,
    gh,
    isolated_registry,
    job_json,
    other_api,
    other_user,
    plan_of,
    pytestmark,
    status_of,
    submit,
    trash,
    unpublish_request,
    user,
)
from tests.helpers import assert_error_body


def _fresh(gh: Api, title: str = "계획 글") -> dict[str, Any]:
    post = create_post(gh, title)
    save(gh, post, doc_of("본문"))
    trash(gh, post)
    return post


def _raw(api: Api, body: dict[str, Any]) -> Any:
    return api.post("/api/v1/jobs", body)


def test_a09_r06_plan_of_a_post_outside_the_trash_has_a_blocker_and_no_token(gh: Api) -> None:
    post = create_post(gh, "휴지통 밖")
    plan = plan_of(gh, post)
    assert plan["trashed"] is False and plan["confirm_token"] is None and plan["expires_at"] is None
    assert [b["code"] for b in plan["blockers"]] == ["NOT_TRASHED"]
    assert plan["drive"] == {"files": "NONE", "connection_status": "CONNECTED", "version_count": 0}
    assert plan["unsynced"] is False and plan["revision"] == 0


def test_a09_r06_not_trashed_job_is_refused(gh: Api) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 200
    resp = _raw(gh, delete_request(post, plan))
    assert_error_body(resp, "A09_POST_NOT_TRASHED", 409)
    assert Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_plan_reports_unsynced_content(gh: Api) -> None:
    post = _fresh(gh)  # saved but never synced
    plan = plan_of(gh, post)
    assert plan["unsynced"] is True and plan["drive"]["files"] == "NONE"
    assert plan["publications"] == [] and plan["counts"]["relations"] == 0


def test_a09_r06_token_is_required_and_other_kind_fields_are_refused(gh: Api) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    body = delete_request(post, plan)
    del body["confirm_token"]
    assert_error_body(_raw(gh, body), "VALIDATION_FAILED", 422)
    extra = delete_request(post, plan, approved_paths=["posts/x.md"])
    resp = _raw(gh, extra)
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert "approved_paths" in json.loads(resp.content)["details"]["fields"]
    assert Job.objects.filter(kind="POST_DELETE").count() == 0


def test_a09_r06_token_is_one_time(gh: Api) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    first = submit(gh, delete_request(post, plan))
    assert gh.post(f"/api/v1/jobs/{first['id']}/cancel").status_code == 200  # PENDING -> CANCELLED
    resp = _raw(gh, delete_request(post, plan))  # new idempotency_key, same token
    assert_error_body(resp, "A09_DELETE_CONFIRM_INVALID", 409)
    assert Post.objects.get(id=post["id"]).purge_job_id is None


def test_a09_r06_token_expires_after_ten_minutes(gh: Api, fake_clock: Any) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    fake_clock.advance(9 * 60)
    fresh = plan_of(gh, post)  # a new plan replaces the previous token ...
    fake_clock.advance(2 * 60)  # ... and this one is 11 minutes old only for the first plan
    assert_error_body(_raw(gh, delete_request(post, plan)), "A09_DELETE_CONFIRM_INVALID", 409)
    ok = submit(gh, delete_request(post, fresh))  # 2 minutes old: valid
    assert ok["kind"] == "POST_DELETE"
    other = _fresh(gh, "만료 글")
    stale = plan_of(gh, other)
    fake_clock.advance(10 * 60 + 1)
    assert_error_body(_raw(gh, delete_request(other, stale)), "A09_DELETE_CONFIRM_INVALID", 409)


def test_a09_r06_a_new_plan_invalidates_the_previous_token(gh: Api) -> None:
    post = _fresh(gh)
    first = plan_of(gh, post)
    second = plan_of(gh, post)
    assert first["confirm_token"] != second["confirm_token"]
    assert_error_body(_raw(gh, delete_request(post, first)), "A09_DELETE_CONFIRM_INVALID", 409)
    assert submit(gh, delete_request(post, second))["state"] == "PENDING"


def test_a09_r06_token_is_bound_to_its_post_and_revision(gh: Api) -> None:
    post_a, post_b = _fresh(gh, "A"), _fresh(gh, "B")
    plan_a, plan_b = plan_of(gh, post_a), plan_of(gh, post_b)
    wrong_post = delete_request(post_a, plan_a, confirm_token=plan_b["confirm_token"])
    assert_error_body(_raw(gh, wrong_post), "A09_DELETE_CONFIRM_INVALID", 409)
    # the revision of the request must be the post's current one
    stale = delete_request(post_a, plan_a, revision=plan_a["revision"] + 5)
    assert_error_body(_raw(gh, stale), "REVISION_CONFLICT", 409)
    # a token minted for an older revision no longer fits
    assert gh.post(f"/api/v1/posts/{post_a['id']}/restore").status_code == 200
    save(gh, post_a, doc_of("새 본문"))
    trash(gh, post_a)
    now = plan_of(gh, post_a)
    assert now["revision"] == plan_a["revision"] + 1
    old_token_new_revision = delete_request(post_a, now, confirm_token=plan_a["confirm_token"])
    assert_error_body(_raw(gh, old_token_new_revision), "A09_DELETE_CONFIRM_INVALID", 409)
    assert_error_body(_raw(gh, delete_request(post_a, plan_a)), "REVISION_CONFLICT", 409)


def test_a09_r06_other_users_see_404_and_cannot_use_the_token(
    gh: Api, other_api: Api, other_user: Any
) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    assert_error_body(other_api.post(f"/api/v1/posts/{post['id']}/deletion-plan"), "NOT_FOUND", 404)
    assert_error_body(_raw(other_api, delete_request(post, plan)), "NOT_FOUND", 404)
    mine = _fresh(other_api, "남의 글")
    own_plan = plan_of(other_api, mine)
    stolen = delete_request(mine, own_plan, confirm_token=plan["confirm_token"])
    assert_error_body(_raw(other_api, stolen), "A09_DELETE_CONFIRM_INVALID", 409)
    assert (
        Post.objects.filter(id=post["id"]).exists() and Post.objects.filter(id=mine["id"]).exists()
    )
    # the owner's token still works afterwards
    assert submit(gh, delete_request(post, plan))["kind"] == "POST_DELETE"


def test_a09_r06_plan_requires_a_session_and_csrf(gh: Api, user: Any) -> None:
    post = _fresh(gh)
    assert_error_body(
        gh.post(f"/api/v1/posts/{post['id']}/deletion-plan", csrf=False), "CSRF_FAILED", 403
    )
    assert_error_body(
        Api().post(f"/api/v1/posts/{post['id']}/deletion-plan", csrf=False), "AUTH_REQUIRED", 401
    )


def test_a09_r06_active_delete_blocks_a_second_delete(gh: Api) -> None:
    post = _fresh(gh)
    plan = plan_of(gh, post)
    first = submit(gh, delete_request(post, plan))
    again = plan_of(gh, post)
    assert [b["code"] for b in again["blockers"]] == ["DELETE_ACTIVE"]
    assert again["blockers"][0]["job_id"] == first["id"] and again["confirm_token"] is None
    resp = _raw(gh, delete_request(post, plan))
    body = assert_error_body(resp, "A09_DELETE_BLOCKED", 409)
    assert body["details"] == {"reason": "DELETE_ACTIVE", "job_id": first["id"]}


def test_a09_r06_active_publish_blocks_the_delete(gh: Api) -> None:
    from apps.jobs import interfaces as jobs

    post = _fresh(gh)
    plan = plan_of(gh, post)  # token while nothing blocks
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 200
    from tests.a07.helpers import new_preview, publish_request

    preview = new_preview(gh, post)
    job = submit(gh, publish_request(post, preview))  # PENDING GITHUB_PUBLISH
    trash(gh, post)
    blocked = plan_of(gh, post)
    assert [b["code"] for b in blocked["blockers"]] == ["PUBLISH_ACTIVE"]
    assert blocked["blockers"][0]["job_id"] == job["id"] and blocked["confirm_token"] is None
    body = assert_error_body(_raw(gh, delete_request(post, plan)), "A09_DELETE_BLOCKED", 409)
    assert body["details"] == {"reason": "PUBLISH_ACTIVE", "job_id": job["id"]}
    assert jobs.get_registration("POST_DELETE") is not None
    # a rejected intake does not burn the token: once the publish ended it works
    run_jobs()
    assert job_json(gh, job["id"])["state"] in ("SUCCESS", "FAILED")
    again = plan_of(gh, post)
    assert again["blockers"] == [] and again["confirm_token"]

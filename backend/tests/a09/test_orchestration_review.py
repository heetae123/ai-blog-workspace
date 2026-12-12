# ruff: noqa: F811 (pytest fixtures are imported from orch_support)
from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.drive.adapters import fake_drive
from apps.drive.models import DrivePostFile, DriveVersion
from apps.jobs.models import Job
from apps.posts import interfaces as posts_if
from apps.posts.models import Post
from apps.publish.adapters import fake_github
from apps.publish.models import Publication
from tests.a03.helpers import Api, create_post, doc_of, save
from tests.a05.helpers import force_due, later, run_jobs
from tests.a07.helpers import repo_files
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
from tests.helpers import assert_error_body, assert_matches


def _resolve(api: Api, job_id: str, decision: str) -> Any:
    review = job_json(api, job_id)["review"]
    return api.post(
        f"/api/v1/jobs/{job_id}/resolve",
        {
            "decision": decision,
            "review_token": review["token"],
            "idempotency_key": str(uuid.uuid4()),
        },
    )


def _trashed_full(gh: Api, user: Any) -> dict[str, Any]:
    post = full_post(gh, user)
    trash(gh, post)
    return post


def _start(gh: Api, post: dict[str, Any]) -> dict[str, Any]:
    return finish_delete(gh, post)


def _folder(post: dict[str, Any]) -> str:
    return DrivePostFile.objects.get(post_id=post["id"]).post_folder_id or ""


def _summary(job_id: str) -> dict[str, Any]:
    row = Job.objects.get(id=job_id)
    assert row.result_summary is not None
    return dict(row.result_summary)


def test_a09_r06_drive_permission_denied_asks_and_retry_finishes(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    folder = _folder(post)
    fake_drive.inject_fault(user.pk, "trash_file", "PERMISSION")
    job = _start(gh, post)
    run_jobs()
    waiting = job_json(gh, job["id"])
    assert waiting["state"] == "REVIEW_REQUIRED" and waiting["step"] == "drive_trash"
    review = waiting["review"]
    assert review["reason"] == "PERMISSION_CHANGED"
    assert review["options"] == ["RETRY", "ACCEPT_REMOTE", "ABORT"]
    details = review["details"]
    assert details["target"] == "DRIVE_FILES" and details["post_id"] == post["id"]
    assert details["local_title"] == "삭제할 글" and details["cause"] == "PERMISSION_DENIED"
    assert details["version_count"] >= 1 and details["account_label"]
    assert "다시 찾지 못합니다" in review["message"]
    # the post is marked past the commit point: no restore, no sync, nothing deleted yet
    assert Post.objects.get(id=post["id"]).purge_job_id == uuid.UUID(job["id"])
    resp = gh.post(f"/api/v1/posts/{post['id']}/restore")
    body = assert_error_body(resp, "A03_POST_TRASHED", 409)
    assert body["details"] == {"reason": "PURGING", "job_id": job["id"]}
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()

    assert _resolve(gh, job["id"], "RETRY").status_code == 202
    run_jobs()
    done = job_json(gh, job["id"])
    assert done["state"] == "SUCCESS"
    assert _summary(job["id"])["drive"] == "TRASHED"
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is True
    assert not Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_accept_remote_leaves_drive_files_and_finishes_locally(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    folder = _folder(post)
    versions = DriveVersion.objects.filter(post_id=post["id"]).count()
    fake_drive.inject_fault(user.pk, "trash_file", "PERMISSION")
    job = _start(gh, post)
    run_jobs()
    assert _resolve(gh, job["id"], "ACCEPT_REMOTE").status_code == 202
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    summary = _summary(job["id"])
    assert summary["drive"] == "LEFT_IN_DRIVE" and summary["versions_trashed"] == 0
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is False  # Drive untouched
    assert not DrivePostFile.objects.filter(post_id=post["id"]).exists()
    assert not DriveVersion.objects.filter(post_id=post["id"]).exists() and versions >= 1
    assert not Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_drive_not_connected_offers_the_same_decisions(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    assert gh.delete("/api/v1/auth/connections/google_drive").status_code == 204
    plan = plan_of(gh, post)
    assert (
        plan["drive"]["connection_status"] == "NOT_CONNECTED"
        and plan["drive"]["files"] == "PRESENT"
    )
    job = submit(gh, delete_request(post, plan))
    run_jobs()
    review = job_json(gh, job["id"])["review"]
    assert review["details"]["cause"] == "NOT_CONNECTED"
    assert review["options"] == ["RETRY", "ACCEPT_REMOTE", "ABORT"]
    # RETRY without reconnecting asks again (a new review, not a failure)
    assert _resolve(gh, job["id"], "RETRY").status_code == 202
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "REVIEW_REQUIRED"
    assert _resolve(gh, job["id"], "ACCEPT_REMOTE").status_code == 202
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    assert not Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_abort_after_the_commit_point_keeps_the_mark_and_resume_finishes(
    gh: Api, user: Any
) -> None:
    post = _trashed_full(gh, user)
    fake_drive.inject_fault(user.pk, "trash_file", "PERMISSION")
    job = _start(gh, post)
    run_jobs()
    assert _resolve(gh, job["id"], "ABORT").status_code == 202
    assert job_json(gh, job["id"])["state"] == "CANCELLED"
    row = Post.objects.get(id=post["id"])
    assert row.trashed and row.purge_job_id == uuid.UUID(job["id"])  # still "삭제 미완료"
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 409
    plan = plan_of(gh, post)
    assert plan["resume"] is True and plan["blockers"] == [] and plan["confirm_token"]
    second = submit(gh, delete_request(post, plan))
    run_jobs()
    assert job_json(gh, second["id"])["state"] == "SUCCESS"
    assert not Post.objects.filter(id=post["id"]).exists()
    assert _summary(second["id"])["drive"] == "TRASHED"


def test_a09_r06_retryable_drive_errors_are_retried_automatically(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    folder = _folder(post)
    fake_drive.inject_fault(user.pk, "trash_file", "TIMEOUT", times=2)
    job = _start(gh, post)
    run_jobs()
    state = job_json(gh, job["id"])
    assert state["state"] == "RETRYING" and state["error"]["retryable"] is True
    for _ in range(3):
        force_due(Job.objects.get(id=job["id"]))
        run_jobs()
    done = job_json(gh, job["id"])
    assert done["state"] == "SUCCESS" and done["attempt"] == 3
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is True


def test_a09_r06_lost_trash_response_is_repeated_safely(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    folder = _folder(post)
    fake_drive.inject_fault(user.pk, "trash_file", "LOST_RESPONSE")
    job = _start(gh, post)
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "RETRYING"
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is True  # the write landed
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()  # but A05 does not know yet
    force_due(Job.objects.get(id=job["id"]))
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    assert not Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_a_killed_worker_before_purge_local_resumes_without_repeating_drive(
    gh: Api, user: Any, fake_clock: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from apps.jobs.orchestration import post_delete
    from tests.a09.support import WorkerKilled, make_worker

    post = _trashed_full(gh, user)
    real = post_delete.assets.release_post_usage
    calls: list[int] = []

    def die_once(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
        calls.append(1)
        if len(calls) == 1:
            raise WorkerKilled  # kill -9 inside the purge transaction
        real(owner_id, post_id)

    monkeypatch.setattr(post_delete.assets, "release_post_usage", die_once)
    job = _start(gh, post)
    worker = make_worker()
    worker.run(once=True)
    stuck = Job.objects.get(id=job["id"])
    assert stuck.state == "RUNNING"
    # the transaction rolled back: the post and its usage are intact, Drive is already trashed
    assert Post.objects.get(id=post["id"]).purge_job_id == uuid.UUID(job["id"])
    assert not DrivePostFile.objects.filter(post_id=post["id"]).exists()
    names = {s.name for s in stuck.step_records.all()}
    assert {"commit_point", "drive_trash"} <= names and "purge_local" not in names
    fake_clock.advance(61)
    worker.run(once=True)  # lease expiry -> RETRYING
    fake_clock.advance(120)
    worker.run(once=True)
    final = Job.objects.get(id=job["id"])
    assert final.state == "SUCCESS", final.error
    assert not Post.objects.filter(id=post["id"]).exists()
    assert _summary(job["id"])["relations_deleted"] == 1


def test_a09_r06_failure_before_the_commit_point_withdraws_the_mark(
    gh: Api, user: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from apps.jobs.orchestration import post_delete

    post = _trashed_full(gh, user)
    job = _start(gh, post)
    other_job = uuid.uuid4()
    fake_active = type("V", (), {"id": other_job})()
    monkeypatch.setattr(post_delete.jobs, "list_active_jobs", lambda *a, **k: [fake_active])
    run_jobs()
    failed = job_json(gh, job["id"])
    assert failed["state"] == "FAILED" and failed["error"]["code"] == "A09_DELETE_BLOCKED"
    assert failed["error"]["details"]["reason"] == "PUBLISH_ACTIVE"
    assert "commit_point" not in {s["name"] for s in failed["steps"]}
    row = Post.objects.get(id=post["id"])
    assert row.purge_job_id is None and row.trashed  # nothing deleted, mark withdrawn
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 200  # restorable
    assert_matches(gh.get(f"/api/v1/posts/{post['id']}"), "Post.json")


def test_a09_r06_restore_between_intake_and_start_fails_the_job_without_deleting(
    gh: Api, user: Any
) -> None:
    post = _trashed_full(gh, user)
    job = _start(gh, post)
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 200
    run_jobs()
    failed = job_json(gh, job["id"])
    assert failed["state"] == "FAILED" and failed["error"]["code"] == "A09_POST_NOT_TRASHED"
    row = Post.objects.get(id=post["id"])
    assert row.purge_job_id is None and not row.trashed
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()
    # retry without a new token stays refused and still deletes nothing
    assert gh.post(f"/api/v1/jobs/{job['id']}/retry").status_code == 202
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "FAILED"
    assert Post.objects.filter(id=post["id"]).exists()


def test_a09_r06_pending_delete_cancelled_leaves_the_post_untouched(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    job = _start(gh, post)
    assert gh.post(f"/api/v1/jobs/{job['id']}/cancel").status_code == 200
    run_jobs()
    row = Post.objects.get(id=post["id"])
    assert row.purge_job_id is None
    assert gh.post(f"/api/v1/posts/{post['id']}/restore").status_code == 200


def test_a09_r06_purge_marked_post_is_left_out_of_sync_scheduling(gh: Api, user: Any) -> None:
    from apps.jobs import interfaces as jobs

    post = create_post(gh, "동기화 대기")
    save(gh, post, doc_of("아직 동기화 전"))
    trash(gh, post)
    twin = create_post(gh, "동기화 대기 2")
    save(gh, twin, doc_of("아직 동기화 전"))
    trash(gh, twin)
    marked = posts_if.begin_post_purge(
        user.pk, uuid.UUID(post["id"]), revision=post["revision"], job_id=uuid.uuid4()
    )
    assert marked == "MARKED"
    assert posts_if.enqueue_due_syncs(later(61)) == 1  # only the unmarked twin
    assert [j.post_id for j in Job.objects.filter(kind="DRIVE_SYNC")] == [uuid.UUID(twin["id"])]
    assert jobs.list_active_jobs(user.pk, post_id=uuid.UUID(post["id"])) == []


def test_a09_r06_github_withdrawal_after_the_delete_is_a_separate_job(gh: Api, user: Any) -> None:
    post = _trashed_full(gh, user)
    plan = plan_of(gh, post)
    pub = plan["publications"][0]
    job = submit(gh, delete_request(post, plan))
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    assert repo_files(user)  # still published
    row = Publication.objects.get(post_id=post["id"])
    assert pub["removable_paths"]
    # a first withdrawal fails (GitHub unavailable), the local delete stays
    fake_github.inject_fault(user.pk, "*", "FORBIDDEN", times=50)
    un = submit(gh, unpublish_request(post, str(row.destination_id), pub["removable_paths"]))
    run_jobs()
    failed = job_json(gh, un["id"])
    assert failed["state"] in ("FAILED", "REVIEW_REQUIRED", "RETRYING")
    assert not Post.objects.filter(id=post["id"]).exists() and repo_files(user)
    fake_github.clear_faults(user.pk)
    if failed["state"] == "RETRYING":
        force_due(Job.objects.get(id=un["id"]))
    elif failed["state"] == "FAILED":
        assert gh.post(f"/api/v1/jobs/{un['id']}/retry").status_code == 202
    else:
        assert _resolve(gh, un["id"], "RETRY").status_code == 202
    run_jobs()
    assert job_json(gh, un["id"])["state"] == "SUCCESS"
    assert repo_files(user) == {}
    after = Publication.objects.get(post_id=post["id"])
    assert after.state == "UNPUBLISHED" and after.post_id == uuid.UUID(post["id"])


def test_a09_r06_other_users_data_is_never_touched(gh: Api, user: Any, other_api: Api) -> None:
    mine = _trashed_full(gh, user)
    theirs = create_post(other_api, "남의 글")
    save(other_api, theirs, doc_of("본문"))
    trash(other_api, theirs)
    job = _start(gh, mine)
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    assert Post.objects.filter(id=theirs["id"], trashed=True, purge_job_id=None).exists()
    assert_error_body(other_api.get(f"/api/v1/jobs/{job['id']}"), "NOT_FOUND", 404)

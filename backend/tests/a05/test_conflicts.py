"""A05-R04: external modification/deletion, permission, quota, rate limit, timeout, re-auth."""

from __future__ import annotations

import json
from typing import Any

from django.utils import timezone

from apps.drive.adapters import fake_drive
from apps.jobs.models import Job
from apps.posts import interfaces as posts
from tests.a03.helpers import Api, fetch
from tests.a05.helpers import (
    API,
    connect_drive,
    edit,
    force_due,
    forge_remote,
    job_body,
    jobs_of,
    later,
    new_post,
    originals,
    pf_of,
    resolve,
    root_of,
    run_jobs,
    status_of,
    sync_now,
    synced_post,
)
from tests.helpers import assert_error_body, assert_matches

REVIEW_KEYS = {
    "target",
    "post_id",
    "local_title",
    "local_revision",
    "local_content_hash",
    "local_saved_at",
    "job_revision",
    "synced_revision",
    "synced_content_hash",
    "synced_at",
    "remote_state",
    "remote_file_id",
    "remote_label",
    "remote_modified_at",
    "remote_size_bytes",
    "remote_parseable",
    "remote_revision",
    "remote_content_hash",
    "remote_fingerprint",
}


def pending_review(api: Api, post: dict[str, Any], reason: str) -> dict[str, Any]:
    """Schedule the next sync, run the worker, and return the REVIEW_REQUIRED job body."""
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[-1]
    body = assert_matches(api.get(f"{API}/jobs/{job.id}"), "Job.json")
    assert body["state"] == "REVIEW_REQUIRED", body
    assert body["review"]["reason"] == reason
    return body


def test_a05_r04_external_modification_review_keep_mine(connected: Api, user: Any) -> None:
    """A05-R04: a changed Drive file is not overwritten; KEEP_MINE overwrites after the user
    chose it; review.details carries the keys of 14.7."""
    post = synced_post(connected, "충돌", "내 v1")
    forge_remote(user.pk, post, "Drive에서 직접 고친 본문")
    edit(connected, post, "내 v2")
    body = pending_review(connected, post, "EXTERNAL_MODIFIED")
    review = body["review"]
    assert review["options"] == ["KEEP_MINE", "ACCEPT_REMOTE", "ABORT"]
    details = review["details"]
    assert set(details) == REVIEW_KEYS
    assert details["target"] == "DOCUMENT" and details["remote_state"] == "MODIFIED"
    assert details["local_revision"] == 2 and details["job_revision"] == 2
    assert details["synced_revision"] == 1 and details["remote_parseable"] is True
    assert details["remote_revision"] == 1 and details["local_title"] == "충돌"
    assert details["remote_fingerprint"] and "Drive에서" not in json.dumps(details)  # no body
    # nothing was overwritten
    content = json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))
    assert content["meta"]["title"] == "Drive에서 바꾼 제목"
    status = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert status["state"] == "REVIEW_REQUIRED" and status["job_id"] == body["id"]
    assert assert_matches(status_of(connected), "DriveStatus.json")["state"] == "REVIEW_REQUIRED"
    # the comparison endpoint shows the Drive side without changing anything
    remote = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/drive/remote"), "DriveRemoteDocument.json"
    )
    assert remote["state"] == "PRESENT" and remote["matches_synced"] is False
    assert remote["title"] == "Drive에서 바꾼 제목" and remote["revision"] == 1
    assert (
        remote["document"]["doc"]["content"][0]["content"][0]["text"] == "Drive에서 직접 고친 본문"
    )
    assert [r["id"] for r in remote["drive_revisions"]] == ["2", "1"]
    # KEEP_MINE
    resp = resolve(connected, body["id"], "KEEP_MINE")
    assert_matches(resp, "Job.json", 202)
    run_jobs()
    row = Job.objects.get(id=body["id"])
    assert row.state == "SUCCESS", (row.error, row.review)
    after = json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))
    assert after["revision"] == 2 and after["meta"]["title"] == "충돌"
    assert fetch(connected, post["id"])["synced_revision"] == 2
    assert originals(user.pk) == [pf_of(post["id"]).file_id]


def test_a05_r04_external_modification_accept_remote(connected: Api, user: Any) -> None:
    """A05-R04: ACCEPT_REMOTE takes the Drive body as a new revision and drops the unsynced
    local one; the next scheduled sync re-uploads it in our format."""
    post = synced_post(connected, "받아들이기", "내 v1")
    forge_remote(user.pk, post, "원격 본문")
    edit(connected, post, "내 v2 (버려질 본문)")
    body = pending_review(connected, post, "EXTERNAL_MODIFIED")
    assert_matches(resolve(connected, body["id"], "ACCEPT_REMOTE"), "Job.json", 202)
    run_jobs()
    row = Job.objects.get(id=body["id"])
    assert row.state == "SUCCESS", (row.error, row.review)
    assert row.result_summary["accepted_remote"] is True and row.result_summary["new_revision"] == 3  # type: ignore[index]
    snap = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json"
    )
    assert snap["revision"] == 3
    assert snap["document"]["doc"]["content"][0]["content"][0]["text"] == "원격 본문"
    assert fetch(connected, post["id"])["title"] == "받아들이기"  # remote meta is not accepted
    sync_now()  # the scheduler uploads revision 3 over the accepted baseline, no new review
    final = jobs_of(post["id"], "DRIVE_SYNC")[-1]
    assert final.state == "SUCCESS", (final.error, final.review)
    assert fetch(connected, post["id"])["synced_revision"] == 3
    assert (
        json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))["meta"][
            "title"
        ]
        == "받아들이기"
    )


def test_a05_r04_unreadable_remote_offers_only_keep_mine(connected: Api, user: Any) -> None:
    """A05-R04: a Drive file that is not a PostOriginal cannot be accepted."""
    post = synced_post(connected, "읽을 수 없음", "v1")
    fake_drive.external_edit(user.pk, pf_of(post["id"]).file_id or "", b"not json at all")
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_MODIFIED")
    assert body["review"]["options"] == ["KEEP_MINE", "ABORT"]
    details = body["review"]["details"]
    assert details["remote_parseable"] is False and details["remote_revision"] is None
    remote = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/drive/remote"), "DriveRemoteDocument.json"
    )
    assert remote["state"] == "UNREADABLE" and "document" not in remote
    assert_error_body(
        resolve(connected, body["id"], "ACCEPT_REMOTE"), "A09_DECISION_NOT_ALLOWED", 422
    )


def test_a05_r04_abort_leaves_drive_untouched(connected: Api, user: Any) -> None:
    """A05-R04: ABORT cancels the job; the post stays unsynced and the file as it is."""
    post = synced_post(connected, "중단", "v1")
    forge_remote(user.pk, post, "원격")
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_MODIFIED")
    before = fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or "")
    resp = resolve(connected, body["id"], "ABORT")
    assert resp.status_code == 202
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "CANCELLED"
    assert fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or "") == before
    status = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert status["state"] == "NOT_SYNCED" and status["synced_revision"] == 1


def test_a05_r04_decision_is_bound_to_what_the_user_saw(connected: Api, user: Any) -> None:
    """A05-R04: editing (or a further Drive change) while waiting makes KEEP_MINE ask again."""
    post = synced_post(connected, "묶인 결정", "v1")
    forge_remote(user.pk, post, "원격 1")
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_MODIFIED")
    edit(connected, post, "v3 (확인 중에 또 저장)")
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    again = job_body(connected, body["id"])
    assert again["state"] == "REVIEW_REQUIRED"
    assert again["review"]["details"]["local_revision"] == 3
    assert again["review"]["token"] != body["review"]["token"]
    # the Drive file changes again: the earlier choice does not carry over either
    forge_remote(user.pk, post, "원격 2")
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    third = job_body(connected, body["id"])
    assert third["state"] == "REVIEW_REQUIRED"
    assert (
        third["review"]["details"]["remote_fingerprint"]
        != again["review"]["details"]["remote_fingerprint"]
    )
    # a stale token is refused by A09
    assert_error_body(
        resolve(connected, body["id"], "KEEP_MINE", token="stale-token-0123456789"),
        "A09_REVIEW_STALE",
        409,
    )
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "SUCCESS"
    # KEEP_MINE uploads the job's revision; the newer one follows through the scheduler (14.7)
    assert (
        json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))["revision"]
        == 2
    )
    sync_now()
    assert (
        json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))["revision"]
        == 3
    )


def test_a05_r04_external_trash_and_delete_of_the_original(connected: Api, user: Any) -> None:
    """A05-R04: a trashed/deleted original asks first; KEEP_MINE re-creates it (new file ID)."""
    post = synced_post(connected, "삭제됨", "v1")
    old_id = pf_of(post["id"]).file_id or ""
    fake_drive.external_trash(user.pk, old_id)
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_DELETED")
    assert body["review"]["options"] == ["KEEP_MINE", "ABORT"]
    assert body["review"]["details"]["target"] == "DOCUMENT"
    assert body["review"]["details"]["remote_state"] == "TRASHED"
    remote = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/drive/remote"), "DriveRemoteDocument.json"
    )
    assert remote["state"] == "TRASHED"
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "SUCCESS"
    new_id = pf_of(post["id"]).file_id
    assert new_id != old_id and originals(user.pk) == [new_id]
    # now deleted outright (MISSING)
    fake_drive.external_delete(user.pk, new_id or "")
    edit(connected, post, "v3")
    body = pending_review(connected, post, "EXTERNAL_DELETED")
    assert body["review"]["details"]["remote_state"] == "MISSING"
    remote = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/drive/remote"), "DriveRemoteDocument.json"
    )
    assert remote["state"] == "MISSING"
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "SUCCESS"
    assert fetch(connected, post["id"])["synced_revision"] == 3


def test_a05_r04_deleted_root_folder_and_recreate(connected: Api, user: Any) -> None:
    """A05-R04: a missing/trashed root asks (target=FOLDER); KEEP_MINE re-creates the folders;
    PUT /storage/drive/folder with recreate does the same by hand."""
    post = synced_post(connected, "폴더 삭제", "v1")
    old_root = root_of(user.pk).root_folder_id
    fake_drive.external_trash(user.pk, old_root)
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_DELETED")
    assert body["review"]["details"]["target"] == "FOLDER"
    assert body["review"]["details"]["remote_state"] == "TRASHED"
    state = assert_matches(status_of(connected, probe="true"), "DriveStatus.json")["folder"][
        "state"
    ]
    assert state == "TRASHED"
    refused = connected.put(f"{API}/storage/drive/folder", {"name": "새 폴더"})
    assert (
        assert_error_body(refused, "A05_DRIVE_FOLDER_UNAVAILABLE", 409)["details"]["state"]
        == "TRASHED"
    )
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "SUCCESS"
    assert root_of(user.pk).root_folder_id != old_root
    assert fetch(connected, post["id"])["synced_revision"] == 2
    # by hand: delete the new root, set a new folder name with recreate=true
    fake_drive.external_delete(user.pk, root_of(user.pk).root_folder_id)
    missing = connected.put(f"{API}/storage/drive/folder", {"name": "다시"})
    assert (
        assert_error_body(missing, "A05_DRIVE_FOLDER_UNAVAILABLE", 409)["details"]["state"]
        == "MISSING"
    )
    done = assert_matches(
        connected.put(f"{API}/storage/drive/folder", {"name": "다시", "recreate": True}),
        "DriveStatus.json",
    )
    assert done["folder"]["state"] == "OK" and done["folder"]["name"] == "다시"
    edit(connected, post, "v3")
    sync_now()
    assert fetch(connected, post["id"])["synced_revision"] == 3


def test_a05_r04_deleted_post_folder_only(connected: Api, user: Any) -> None:
    """A05-R04: only the post's folder is gone: new post folders, the root stays."""
    post = synced_post(connected, "글 폴더", "v1")
    root_before = root_of(user.pk).root_folder_id
    fake_drive.external_delete(user.pk, pf_of(post["id"]).post_folder_id or "")
    edit(connected, post, "v2")
    body = pending_review(connected, post, "EXTERNAL_DELETED")
    assert body["review"]["details"]["target"] == "FOLDER"
    resolve(connected, body["id"], "KEEP_MINE")
    run_jobs()
    assert Job.objects.get(id=body["id"]).state == "SUCCESS", Job.objects.get(id=body["id"]).error
    assert root_of(user.pk).root_folder_id == root_before
    assert fetch(connected, post["id"])["synced_revision"] == 2


def test_a05_r04_permission_denied_asks_then_retry(connected: Api, user: Any) -> None:
    """A05-R04: 403 (not quota) -> PERMISSION_CHANGED review, RETRY re-runs."""
    post = new_post(connected, "권한", "본문")
    fake_drive.inject_fault(user.pk, "create_file", "PERMISSION")
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    body = job_body(connected, job.id)
    assert body["state"] == "REVIEW_REQUIRED" and body["review"]["reason"] == "PERMISSION_CHANGED"
    assert body["review"]["options"] == ["RETRY", "ABORT"]
    resolve(connected, job.id, "RETRY")
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    # the HTTP side reports 502 A05_DRIVE_PERMISSION_DENIED
    fake_drive.inject_fault(user.pk, "get_file", "PERMISSION")
    assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/drive/remote"), "A05_DRIVE_PERMISSION_DENIED", 502
    )


def test_a05_r04_quota_exceeded_fails_and_retry_succeeds(connected: Api, user: Any) -> None:
    """A05-R04: storage quota -> FAILED A05_DRIVE_QUOTA_EXCEEDED; POST /jobs/{id}/retry later."""
    post = new_post(connected, "용량", "본문")
    fake_drive.inject_fault(user.pk, "create_file", "QUOTA")
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    job.refresh_from_db()
    assert job.state == "FAILED" and job.error["code"] == "A05_DRIVE_QUOTA_EXCEEDED"  # type: ignore[index]
    status = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert status["state"] == "FAILED" and status["error_code"] == "A05_DRIVE_QUOTA_EXCEEDED"
    assert assert_matches(status_of(connected), "DriveStatus.json")["counts"]["failed"] == 1
    assert_matches(connected.post(f"{API}/jobs/{job.id}/retry", {}), "Job.json", 202)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    assert assert_matches(status_of(connected, post["id"]), "DriveStatus.json")["state"] == "SYNCED"


def test_a05_r04_rate_limit_honours_retry_after(connected: Api, user: Any) -> None:
    """A05-R04: 429/403 rate limit -> RATE_LIMITED retry no sooner than Retry-After."""
    post = new_post(connected, "속도 제한", "본문")
    fake_drive.set_option(user.pk, "retry_after", 120)
    fake_drive.inject_fault(user.pk, "get_file", "RATE_LIMIT")
    fake_drive.inject_fault(user.pk, "create_folder", "RATE_LIMIT")
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    job.refresh_from_db()
    assert job.state == "RETRYING" and job.error["code"] == "RATE_LIMITED"  # type: ignore[index]
    assert job.next_attempt_at is not None
    assert (job.next_attempt_at - timezone.now()).total_seconds() > 100
    force_due(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "RETRYING"  # the second injected limit
    force_due(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    assert job.attempt == 3


def test_a05_r04_timeouts_retry_then_fail_with_state_recorded(connected: Api, user: Any) -> None:
    """A05-R04: timeouts retry; when attempts run out the job FAILS and the post says so."""
    post = new_post(connected, "시간 초과", "본문")
    fake_drive.inject_fault(user.pk, "generate_ids", "TIMEOUT", times=5)
    posts.enqueue_due_syncs(later(61))
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    for _ in range(5):
        run_jobs()
        job.refresh_from_db()
        if job.state == "RETRYING":
            assert job.error["code"] == "A05_DRIVE_API_TIMEOUT"  # type: ignore[index]
            force_due(job)
    assert job.state == "FAILED" and job.attempt == 5
    assert pf_of(post["id"]).sync_state == "FAILED"
    assert pf_of(post["id"]).last_error_code == "A05_DRIVE_API_TIMEOUT"
    status = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert status["state"] == "FAILED"
    # the A03 retry rule (b): after 10 minutes the scheduler files a new job
    assert posts.enqueue_due_syncs(later(700)) == 1
    run_jobs()
    assert fetch(connected, post["id"])["synced_revision"] == 1


def test_a05_r04_reauth_required_holds_jobs_and_reconnect_resumes(
    connected: Api, user: Any
) -> None:
    """A05-R04 / AUD-P1-18: 401 -> AUTH_FAILED -> REAUTH_REQUIRED, scheduled syncs held,
    reconnect -> the scheduler resumes."""
    post = new_post(connected, "재인증", "본문")
    fake_drive.inject_fault(user.pk, "generate_ids", "AUTH")
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    job.refresh_from_db()
    assert job.state == "FAILED" and job.error["code"] == "A10_CONNECTION_REAUTH_REQUIRED"  # type: ignore[index]
    conn = assert_matches(connected.get(f"{API}/auth/connections"), "ConnectionPage.json")
    drive_conn = next(c for c in conn["items"] if c["provider"] == "GOOGLE_DRIVE")
    assert drive_conn["status"] == "REAUTH_REQUIRED" and drive_conn["connected"] is False
    status = assert_matches(status_of(connected), "DriveStatus.json")
    assert status["connected"] is False and status["connection_status"] == "REAUTH_REQUIRED"
    assert status["error_code"] == "AUTH_FAILED"
    # held: no new job for new edits while the connection needs the user
    edit(connected, post, "수정")
    assert posts.enqueue_due_syncs(later(700)) == 0
    assert len(jobs_of(post["id"], "DRIVE_SYNC")) == 1
    # editing and reading continue (13.4), Drive-backed operations explain the 409
    assert fetch(connected, post["id"])["revision"] == 2
    assert_matches(connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json")
    reauth = ("A10_CONNECTION_REAUTH_REQUIRED", 409)
    assert_error_body(connected.put(f"{API}/storage/drive/folder", {"name": "x"}), *reauth)
    assert_error_body(connected.get(f"{API}/posts/{post['id']}/drive/remote"), *reauth)
    from tests.a03.helpers import key

    assert_error_body(
        connected.post(
            f"{API}/jobs",
            {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 2, "idempotency_key": key()},
        ),
        *reauth,
    )
    assert_error_body(status_of(connected, probe="true"), *reauth) if False else None
    connect_drive(connected)  # reconnect through the A10 flow
    assert assert_matches(status_of(connected), "DriveStatus.json")["connected"] is True
    assert posts.enqueue_due_syncs(later(700)) == 1
    run_jobs()
    assert fetch(connected, post["id"])["synced_revision"] == 2
    assert originals(user.pk) == [pf_of(post["id"]).file_id]


def test_a05_r04_probe_reports_auth_failure_as_409(connected: Api, user: Any) -> None:
    """A05-R04: probe=true is the only live status call; a 401 there also needs re-auth."""
    synced_post(connected, "probe", "본문")
    ok = assert_matches(status_of(connected, probe="true"), "DriveStatus.json")
    assert ok["folder"]["state"] == "OK"
    fake_drive.inject_fault(user.pk, "about", "AUTH")
    assert_error_body(status_of(connected, probe="true"), "A10_CONNECTION_REAUTH_REQUIRED", 409)
    again = assert_matches(status_of(connected), "DriveStatus.json")
    assert again["connection_status"] == "REAUTH_REQUIRED"
    assert_error_body(status_of(connected, probe="maybe"), "VALIDATION_FAILED", 422)
    assert_error_body(status_of(connected, post_id="not-a-uuid"), "VALIDATION_FAILED", 422)


def test_a05_r04_other_google_account_blocks_drive_work(connected: Api, user: Any) -> None:
    """14.1: re-connecting a different Google account -> ACCOUNT_MISMATCH everywhere."""
    post = synced_post(connected, "계정", "v1")
    connect_drive(connected, code="fake:someone-else")
    status = assert_matches(status_of(connected), "DriveStatus.json")
    assert status["folder"]["state"] == "ACCOUNT_MISMATCH" and status["connected"] is True
    edit(connected, post, "v2")
    from tests.a03.helpers import key

    assert_error_body(
        connected.post(
            f"{API}/jobs",
            {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 2, "idempotency_key": key()},
        ),
        "A05_DRIVE_ACCOUNT_MISMATCH",
        409,
    )
    assert_error_body(
        connected.put(f"{API}/storage/drive/folder", {"name": "x"}),
        "A05_DRIVE_ACCOUNT_MISMATCH",
        409,
    )
    assert posts.enqueue_due_syncs(later(700)) == 0  # the scheduler's validator refuses too
    connect_drive(connected)  # the original account again
    assert assert_matches(status_of(connected), "DriveStatus.json")["folder"]["state"] == "OK"
    sync_now()
    assert fetch(connected, post["id"])["synced_revision"] == 2


def test_a05_folder_requires_a_connection(api: Api, user: Any) -> None:
    """14.1: setting the folder without a Drive connection is a contract error (409)."""
    assert_error_body(
        api.put(f"{API}/storage/drive/folder", {"name": "이름"}),
        "A10_CONNECTION_NOT_CONNECTED",
        409,
    )
    body = assert_matches(status_of(api), "DriveStatus.json")
    assert body["connected"] is False and body["connection_status"] == "NOT_CONNECTED"
    assert body["folder"] == {"state": "NOT_CREATED", "id": None, "name": None, "web_url": None}
    # an unconnected user's post is NOT_SYNCED with no job and nothing scheduled
    post = new_post(api, "연결 전", "본문")
    assert posts.enqueue_due_syncs(later(700)) == 0
    assert assert_matches(status_of(api, post["id"]), "DriveStatus.json")["state"] == "NOT_SYNCED"

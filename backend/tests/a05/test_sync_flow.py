"""A05-R01, A05-R02, A05-R03: the end-to-end sync through HTTP and the real worker loop."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from apps.drive.adapters import fake_drive
from apps.posts import interfaces as posts
from apps.posts.models import PostReadCache, PostSnapshot
from tests.a03.helpers import Api, body_of, create_post, doc_of, fetch, save
from tests.a05.helpers import (
    API,
    edit,
    jobs_of,
    later,
    new_post,
    originals,
    pf_of,
    root_of,
    run_jobs,
    status_of,
    sync_now,
    synced_post,
)
from tests.helpers import assert_error_body, assert_matches


def test_a05_r02_full_flow_create_save_schedule_upload_reconcile(connected: Api, user: Any) -> None:
    """A05-R02: post -> draft -> A03 scheduler -> DRIVE_SYNC -> original in Drive -> reconcile."""
    post = new_post(connected, "첫 글", "첫 본문")
    assert posts.sync_overview(user.pk).unsynced == 1
    assert posts.enqueue_due_syncs(later(61)) == 1
    run_jobs()
    (job,) = jobs_of(post["id"], "DRIVE_SYNC")
    assert job.state == "SUCCESS", job.error
    assert [s.name for s in job.step_records.order_by("finished_at", "pk")] == [
        "load_snapshot",
        "ensure_folders",
        "check_remote",
        "upload",
        "verify",
        "record",
    ]
    synced = fetch(connected, post["id"])
    assert synced["synced_revision"] == synced["revision"] == 1
    assert not PostSnapshot.objects.filter(post_id=post["id"]).exists()
    cache = PostReadCache.objects.get(post_id=post["id"])
    pf = pf_of(post["id"])
    assert cache.external_ref["file_id"] == pf.file_id
    assert cache.external_ref["file_sha256"] == pf.file_sha256
    content = fake_drive.read_content(user.pk, pf.file_id or "")
    assert hashlib.sha256(content).hexdigest() == pf.file_sha256
    original = json.loads(content)
    assert original["format"] == "aibw.post-original" and original["post_id"] == post["id"]
    assert original["revision"] == 1 and original["meta"]["title"] == "첫 글"
    snap = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json"
    )
    assert snap["source"] == "VERIFIED_CACHE"
    # layout 14.2: root/posts/<post>/document.json (+ versions folder), folders by recorded IDs
    meta = fake_drive.get_meta(user.pk, pf.file_id or "")
    assert meta is not None and meta["name"] == "document.json"
    assert meta["parents"] == [pf.post_folder_id]
    root = root_of(user.pk)
    folder_meta = fake_drive.get_meta(user.pk, pf.post_folder_id or "")
    assert folder_meta is not None and folder_meta["parents"] == [root.posts_folder_id]
    assert fake_drive.get_meta(user.pk, root.root_folder_id)["name"] == "AI Blog Workspace (TEST)"  # type: ignore[index]
    # a fully synced post is not scheduled again
    assert posts.enqueue_due_syncs(later(3600)) == 0


def test_a05_r01_title_change_keeps_file_id_and_count(connected: Api, user: Any) -> None:
    """A05-R01 / R03: a title change and further saves update the same Drive file (ID-based)."""
    post = synced_post(connected, "원래 제목", "본문 1")
    first = pf_of(post["id"]).file_id
    resp = connected.patch(
        f"{API}/posts/{post['id']}", {"title": "바뀐 제목", "base_revision": post["revision"]}
    )
    assert resp.status_code == 200, resp.content
    post["revision"] = body_of(resp)["revision"]
    edit(connected, post, "본문 2")
    edit(connected, post, "본문 3")
    sync_now()
    pf = pf_of(post["id"])
    assert pf.file_id == first and pf.synced_revision == post["revision"]
    assert originals(user.pk) == [first]  # still exactly one original file
    original = json.loads(fake_drive.read_content(user.pk, first or ""))
    assert original["meta"]["title"] == "바뀐 제목" and original["revision"] == post["revision"]
    assert len(fake_drive.get_meta(user.pk, first or "")["revisions"]) == 2  # type: ignore[index]
    # Drive's own revisions are not application versions
    assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")


def test_a05_r02_lost_response_retry_creates_no_duplicate(connected: Api, user: Any) -> None:
    """A05-R02: a create whose response is lost is recognised on the retry (reserved ID)."""
    post = new_post(connected, "응답 유실", "본문")
    fake_drive.inject_fault(user.pk, "create_file", "LOST_RESPONSE")
    posts.enqueue_due_syncs(later(61))
    run_jobs()
    (job,) = jobs_of(post["id"], "DRIVE_SYNC")
    assert job.state == "RETRYING" and job.error["code"] == "EXTERNAL_SERVICE_ERROR"  # type: ignore[index]
    assert len(originals(user.pk)) == 1  # the file exists although the response was lost
    # the retry (jump past the backoff) finds its own write and does not upload again
    Job_retry_now(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", job.error
    assert len(originals(user.pk)) == 1
    assert len(fake_drive.get_meta(user.pk, pf_of(post["id"]).file_id or "")["revisions"]) == 1  # type: ignore[index]
    assert fetch(connected, post["id"])["synced_revision"] == 1


def Job_retry_now(job: Any) -> None:  # noqa: N802 - helper named after what it does
    """Make a RETRYING job runnable now (the backoff wait is not what is under test)."""
    from django.utils import timezone

    type(job).objects.filter(pk=job.pk).update(next_attempt_at=timezone.now())


def test_a05_r02_lost_update_response_is_recognised_as_own_write(connected: Api, user: Any) -> None:
    """A05-R02: an update that landed but whose response was lost is not a 'modification'."""
    post = synced_post(connected, "갱신 유실", "v1")
    edit(connected, post, "v2")
    fake_drive.inject_fault(user.pk, "update_file", "LOST_RESPONSE")
    posts.enqueue_due_syncs(later(61))
    run_jobs()
    job = jobs_of(post["id"], "DRIVE_SYNC")[-1]
    assert job.state == "RETRYING"
    Job_retry_now(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    assert len(fake_drive.get_meta(user.pk, pf_of(post["id"]).file_id or "")["revisions"]) == 2  # type: ignore[index]
    assert fetch(connected, post["id"])["synced_revision"] == 2


def test_a05_r02_verify_mismatch_is_retried(connected: Api, user: Any) -> None:
    """A05-R02: Drive stores other bytes -> A05_DRIVE_VERIFY_MISMATCH, retried, then verified."""
    post = new_post(connected, "검증 실패", "본문")
    fake_drive.inject_fault(user.pk, "create_file", "CORRUPT_WRITE")
    posts.enqueue_due_syncs(later(61))
    run_jobs()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    assert job.state == "RETRYING" and job.error["code"] == "A05_DRIVE_VERIFY_MISMATCH"  # type: ignore[index]
    assert fetch(connected, post["id"])["synced_revision"] is None  # nothing was cleaned up
    assert PostSnapshot.objects.filter(post_id=post["id"]).exists()
    Job_retry_now(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    assert fetch(connected, post["id"])["synced_revision"] == 1
    assert len(originals(user.pk)) == 1


def test_a05_r02_older_job_never_overwrites_a_newer_revision(connected: Api, user: Any) -> None:
    """A05-R02: a pending older sync is superseded; a stale job that still runs skips."""
    post = new_post(connected, "옛 작업", "v1")
    assert posts.enqueue_due_syncs(later(61)) == 1
    edit(connected, post, "v2")
    assert posts.enqueue_due_syncs(later(130)) == 1
    first, second = jobs_of(post["id"], "DRIVE_SYNC")
    assert first.state == "CANCELLED" and first.error["code"] == "A09_SUPERSEDED"  # type: ignore[index]
    run_jobs()
    second.refresh_from_db()
    assert second.state == "SUCCESS"
    content = json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))
    assert content["revision"] == 2
    # a handler run for the old revision after the newer one is verified changes nothing
    from apps.drive.handlers import handle_drive_sync
    from apps.jobs.interfaces import Done

    class Ctx:
        owner_id = user.pk
        job_id = first.id
        attempt = 1
        resolution = None
        request = type("R", (), {"post_id": first.post_id, "revision": 1, "kind": "DRIVE_SYNC"})()

        def completed(self, step: str) -> None:
            return None

        def checkpoint(self, step: str, ref: Any) -> None:
            return None

        def set_step(self, step: str) -> None:
            return None

        def check_cancelled(self) -> None:
            return None

    result = handle_drive_sync(Ctx())  # type: ignore[arg-type]
    assert isinstance(result, Done) and result.summary["skipped"] == "NEWER_ALREADY_SYNCED"
    again = json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))
    assert again["revision"] == 2


def test_a05_r02_download_checksum_fallback_when_drive_gives_no_sha(
    connected: Api, user: Any
) -> None:
    """A05-R02: without sha256Checksum the sync downloads and hashes the file itself."""
    fake_drive.set_option(user.pk, "no_checksum", True)
    post = synced_post(connected, "체크섬 없음", "본문")
    assert fetch(connected, post["id"])["synced_revision"] == 1
    edit(connected, post, "수정")
    sync_now()
    assert fetch(connected, post["id"])["synced_revision"] == 2


def test_a05_r02_read_cache_lost_falls_back_to_the_drive_original(
    connected: Api, user: Any
) -> None:
    """A05-R02 / A03 13.4: with the cache gone, the document is read from Drive and verified."""
    post = synced_post(connected, "캐시 없음", "Drive에서 읽을 본문")
    PostReadCache.objects.filter(post_id=post["id"]).delete()
    snap = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json"
    )
    assert snap["source"] == "DRIVE" and snap["revision"] == 1
    assert PostReadCache.objects.filter(post_id=post["id"]).exists()  # cache rebuilt
    recheck = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document", recheck="true"), "DocumentSnapshot.json"
    )
    assert recheck["recheck"] == "RECHECKED"
    fake_drive.external_edit(user.pk, pf_of(post["id"]).file_id or "", b"{}")
    changed = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document", recheck="true"), "DocumentSnapshot.json"
    )
    assert changed["recheck"] == "REMOTE_CHANGED"
    fake_drive.inject_fault(user.pk, "get_file", "UNAVAILABLE")
    failed = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document", recheck="true"), "DocumentSnapshot.json"
    )
    assert failed["recheck"] == "RECHECK_FAILED"


def test_a05_status_post_and_overall_follow_the_sync(connected: Api, user: Any) -> None:
    """A05-R02: DriveStatus (overall and per post) across NOT_SYNCED -> SYNCING -> SYNCED."""
    empty = status_of(connected)
    body = assert_matches(empty, "DriveStatus.json")
    assert body["connected"] is True and body["folder"]["state"] == "NOT_CREATED"
    assert body["state"] == "SYNCED" and body["counts"]["posts"] == 0
    post = new_post(connected, "상태", "본문")
    body = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert (body["state"], body["current_revision"], body["synced_revision"]) == (
        "NOT_SYNCED",
        1,
        None,
    )
    assert assert_matches(status_of(connected), "DriveStatus.json")["state"] == "NOT_SYNCED"
    posts.enqueue_due_syncs(later(61))
    body = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert body["state"] == "SYNCING"
    assert assert_matches(status_of(connected), "DriveStatus.json")["state"] == "SYNCING"
    run_jobs()
    body = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")
    assert body["state"] == "SYNCED" and body["synced_revision"] == 1 and body["job_id"]
    overall = assert_matches(status_of(connected), "DriveStatus.json")
    assert overall["state"] == "SYNCED" and overall["counts"] == {
        "posts": 1,
        "synced": 1,
        "unsynced": 0,
        "syncing": 0,
        "failed": 0,
        "review_required": 0,
    }
    assert overall["folder"]["state"] == "OK" and overall["folder"]["web_url"]
    assert overall["last_synced_at"] and overall["last_checked_at"]
    assert assert_matches(status_of(connected, post["id"], probe="true"), "DriveStatus.json")[
        "connected"
    ]
    # the blank new post counts as synced at revision 0
    blank = create_post(connected, "빈 글")
    blank_status = assert_matches(status_of(connected, blank["id"]), "DriveStatus.json")
    assert blank_status["state"] == "SYNCED" and blank_status["current_revision"] == 0


def test_a05_immediate_sync_through_post_jobs(connected: Api, user: Any) -> None:
    """A05-R02: 'save now' = POST /jobs DRIVE_SYNC, same validator as the scheduler."""
    post = new_post(connected, "지금 저장", "본문")
    key = "7b9d5a80-3a2e-4d0a-9f3c-0d1d2a3b4c5d"
    resp = connected.post(
        f"{API}/jobs",
        {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 1, "idempotency_key": key},
    )
    job = assert_matches(resp, "Job.json", 202)
    assert job["kind"] == "DRIVE_SYNC"
    stale = connected.post(
        f"{API}/jobs",
        {
            "kind": "DRIVE_SYNC",
            "post_id": post["id"],
            "revision": 0,
            "idempotency_key": "11111111-3a2e-4d0a-9f3c-0d1d2a3b4c5d",
        },
    )
    assert_error_body(stale, "REVISION_CONFLICT", 409)
    run_jobs()
    assert fetch(connected, post["id"])["synced_revision"] == 1
    # replay of the same key returns the first job
    again = assert_matches(
        connected.post(
            f"{API}/jobs",
            {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 1, "idempotency_key": key},
        ),
        "Job.json",
        202,
    )
    assert again["id"] == job["id"]
    # trashed posts keep syncing unsaved text (13.2)
    other = new_post(connected, "휴지통", "지킬 본문")
    connected.delete(f"{API}/posts/{other['id']}")
    sync_now()
    assert fetch(connected, other["id"])["synced_revision"] == 1


def test_a05_root_folder_default_name_and_put_folder(connected: Api, user: Any) -> None:
    """14.1: PUT /storage/drive/folder creates the folder with the chosen name, then renames."""
    resp = connected.put(f"{API}/storage/drive/folder", {"name": "내 블로그 원본"})
    body = assert_matches(resp, "DriveStatus.json")
    assert body["folder"]["state"] == "OK" and body["folder"]["name"] == "내 블로그 원본"
    root_id = body["folder"]["id"]
    assert fake_drive.get_meta(user.pk, root_id)["name"] == "내 블로그 원본"  # type: ignore[index]
    renamed = assert_matches(
        connected.put(f"{API}/storage/drive/folder", {"name": "이름 변경"}), "DriveStatus.json"
    )
    assert renamed["folder"]["id"] == root_id and renamed["folder"]["name"] == "이름 변경"
    assert fake_drive.get_meta(user.pk, root_id)["name"] == "이름 변경"  # type: ignore[index]
    synced_post(connected, "폴더 아래", "본문")  # the first sync uses this folder
    assert root_of(user.pk).root_folder_id == root_id
    # recreate=true while the folder is fine is refused
    refused = connected.put(f"{API}/storage/drive/folder", {"name": "x", "recreate": True})
    err = assert_error_body(refused, "A05_DRIVE_FOLDER_UNAVAILABLE", 409)
    assert err["details"]["state"] == "OK"
    for bad in ({"name": ""}, {"name": "a/b"}, {"name": "x" * 101}, {"name": "ok", "extra": 1}, {}):
        assert_error_body(
            connected.put(f"{API}/storage/drive/folder", bad), "VALIDATION_FAILED", 422
        )


def test_a05_r03_many_saves_keep_one_file_and_no_versions(connected: Api, user: Any) -> None:
    """A05-R03: autosave/sync never creates version copies (AUD-08)."""
    post = synced_post(connected, "여러 번", "v1")
    for n in range(2, 6):
        edit(connected, post, f"v{n}")
        sync_now()
    assert originals(user.pk) == [pf_of(post["id"]).file_id]
    from apps.drive.adapters import fake_drive as fd

    assert fd.file_ids(user.pk, kind="post_version") == []
    page = assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")
    assert page == {"items": [], "next_cursor": None}
    assert doc_of("x")  # helper import used
    assert save is not None

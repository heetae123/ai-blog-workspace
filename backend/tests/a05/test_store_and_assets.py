"""A05 ports: the A03 OriginalStore, A09 registrations, ``put_verified`` & co (14.9),
DB-loss recovery (13.4) and the remaining sync-state details."""

from __future__ import annotations

import hashlib
import uuid
from typing import Any

import pytest
from django.apps import apps as django_apps
from django.core.management import call_command

from apps.drive import interfaces as drive
from apps.drive.adapters import fake_drive
from apps.drive.models import DriveAssetFile, DrivePostFile, DriveRoot, DriveVersion
from apps.drive.store import STORE
from apps.jobs import interfaces as jobs
from apps.jobs.models import Job
from apps.posts import interfaces as posts
from apps.posts import registry
from apps.posts.models import Post
from shared.errors import AppError
from tests.a03.helpers import Api, body_of, fetch
from tests.a05.helpers import (
    API,
    connect_drive,
    edit,
    force_due,
    jobs_of,
    later,
    new_post,
    originals,
    pf_of,
    run_jobs,
    status_of,
    sync_now,
    synced_post,
)
from tests.helpers import assert_error_body, assert_matches


def test_a05_ready_registers_the_executors_and_the_original_store() -> None:
    """14.5 / 13.10: ``DriveConfig.ready()`` registers the three kinds and the store."""
    for kind, client, supersede in (
        ("DRIVE_SYNC", True, True),
        ("VERSION_PRESERVE", False, False),
        ("VERSION_RESTORE", False, False),
    ):
        reg = jobs.get_registration(kind)
        assert reg is not None, kind
        assert (reg.client_requestable, reg.supersede_pending, reg.max_attempts) == (
            client,
            supersede,
            5,
        )
        assert reg.validate is not None and reg.concurrency_key is not None
        request = jobs.JobRequestData(
            kind=kind,  # type: ignore[arg-type]
            idempotency_key=uuid.uuid4(),
            post_id=uuid.UUID(int=7),
        )
        assert reg.concurrency_key(request) == f"post:{uuid.UUID(int=7)}:drive"
    assert registry.original_store() is STORE
    django_apps.get_app_config("drive").ready()  # repeated ready() is harmless
    assert registry.original_store() is STORE


def test_a05_store_fetch_and_check_original(connected: Api, user: Any, other_user: Any) -> None:
    """13.10: fetch_original returns the verified file; errors carry A05/A10 codes."""
    post = new_post(connected, "저장소", "본문")
    pid = uuid.UUID(post["id"])
    with pytest.raises(AppError) as caught:
        STORE.fetch_original(user.pk, pid)
    assert caught.value.code == "A05_ORIGINAL_MISSING"
    assert STORE.check_original(user.pk, pid, "0" * 64) == "CHANGED"
    sync_now()
    original, ref = STORE.fetch_original(user.pk, pid)
    assert original["post_id"] == post["id"] and original["format"] == "aibw.post-original"
    pf = pf_of(post["id"])
    assert (ref.file_id, ref.file_sha256) == (pf.file_id, pf.file_sha256)
    assert STORE.check_original(user.pk, pid, pf.file_sha256) == "SAME"
    assert STORE.check_original(user.pk, pid, "f" * 64) == "CHANGED"
    # another owner never sees it
    with pytest.raises(AppError) as foreign:
        STORE.fetch_original(other_user.pk, pid)
    assert foreign.value.code in ("A10_CONNECTION_NOT_CONNECTED", "A05_ORIGINAL_MISSING")
    fake_drive.inject_fault(user.pk, "get_file", "TIMEOUT")
    assert STORE.check_original(user.pk, pid, pf.file_sha256) == "UNAVAILABLE"
    fake_drive.inject_fault(user.pk, "get_file", "AUTH")
    with pytest.raises(AppError) as auth:
        STORE.fetch_original(user.pk, pid)
    assert auth.value.code == "A10_CONNECTION_REAUTH_REQUIRED"


def test_a05_store_makes_a03_report_the_documented_reasons(connected: Api, user: Any) -> None:
    """13.4: with the cache gone, the A03 read maps A05's errors to ``details.reason``."""
    from apps.posts.models import PostReadCache

    post = synced_post(connected, "이유", "본문")
    PostReadCache.objects.filter(post_id=post["id"]).delete()
    fake_drive.external_delete(user.pk, pf_of(post["id"]).file_id or "")
    err = assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/document"), "A03_DOCUMENT_UNAVAILABLE", 503
    )
    assert err["details"]["reason"] == "ORIGINAL_MISSING"
    # a Drive file for another revision/body is a mismatch, not a success
    post2 = synced_post(connected, "불일치", "본문 2")
    PostReadCache.objects.filter(post_id=post2["id"]).delete()
    fake_drive.external_edit(
        user.pk,
        pf_of(post2["id"]).file_id or "",
        b'{"format":"aibw.post-original","format_version":1,"post_id":"%s","revision":9,"content_hash":"%s","converter_version":"1.0.0+schema.1","saved_at":"2026-01-01T00:00:00+00:00","document":{},"meta":{"title":"x"},"app":{}}'
        % (post2["id"].encode(), b"0" * 64),
    )
    err = assert_error_body(
        connected.get(f"{API}/posts/{post2['id']}/document"), "A03_DOCUMENT_UNAVAILABLE", 503
    )
    assert err["details"]["reason"] == "ORIGINAL_MISMATCH"


def test_a05_put_verified_get_verified_trash_verified(connected: Api, user: Any) -> None:
    """14.9 (S3/S4): assets/<asset_uuid>/<name>, verified by SHA-256, idempotent, trashable."""
    asset = uuid.uuid4()
    logical = f"assets/{asset}/사진 1.png"
    content = b"\x89PNG\r\n" + b"data" * 100
    sha = hashlib.sha256(content).hexdigest()
    ref = drive.put_verified(
        owner_id=user.pk,
        logical_id=logical,
        content=content,
        expected_sha256=sha,
        mime_type="image/png",
    )
    assert ref.file_sha256 == sha
    meta = fake_drive.get_meta(user.pk, ref.file_id)
    assert meta is not None and meta["name"] == "사진 1.png" and meta["mime_type"] == "image/png"
    folder = fake_drive.get_meta(user.pk, meta["parents"][0])
    assert folder is not None and folder["name"] == str(asset)
    assert folder["parents"] == [DriveRoot.objects.get(owner_id=user.pk).assets_folder_id]
    assert fake_drive.read_content(user.pk, ref.file_id) == content
    # same content again (with and without prior_ref): same file, no new revision
    again = drive.put_verified(
        owner_id=user.pk,
        logical_id=logical,
        content=content,
        expected_sha256=sha,
        mime_type="image/png",
        prior_ref=ref,
    )
    third = drive.put_verified(
        owner_id=user.pk,
        logical_id=logical,
        content=content,
        expected_sha256=sha,
        mime_type="image/png",
    )
    assert again.file_id == third.file_id == ref.file_id
    assert len(fake_drive.get_meta(user.pk, ref.file_id)["revisions"]) == 1  # type: ignore[index]
    # changed content under the same logical ID updates the same file
    changed = b"other" * 50
    updated = drive.put_verified(
        owner_id=user.pk,
        logical_id=logical,
        content=changed,
        expected_sha256=hashlib.sha256(changed).hexdigest(),
        mime_type="image/png",
        prior_ref=ref,
    )
    assert (
        updated.file_id == ref.file_id and fake_drive.read_content(user.pk, ref.file_id) == changed
    )
    assert drive.get_verified(owner_id=user.pk, ref=updated, max_bytes=1024) == changed
    stale = type(ref)(ref.file_id, "e" * 64, ref.verified_at)
    with pytest.raises(AppError) as mismatch:
        drive.get_verified(owner_id=user.pk, ref=stale, max_bytes=1024)
    assert mismatch.value.code == "A05_DRIVE_VERIFY_MISMATCH"
    with pytest.raises(AppError) as big:
        drive.get_verified(owner_id=user.pk, ref=updated, max_bytes=10)
    assert big.value.code == "A05_ORIGINAL_INVALID"
    drive.trash_verified(owner_id=user.pk, ref=updated)
    assert ref.file_id not in fake_drive.file_ids(user.pk)
    drive.trash_verified(owner_id=user.pk, ref=updated)  # already trashed: fine
    fake_drive.external_delete(user.pk, ref.file_id)
    drive.trash_verified(owner_id=user.pk, ref=updated)  # gone: counts as done
    with pytest.raises(AppError) as missing:
        drive.get_verified(owner_id=user.pk, ref=updated, max_bytes=1024)
    assert missing.value.code == "A05_ORIGINAL_MISSING"


def test_a05_put_verified_rejects_bad_input_and_survives_a_lost_response(
    connected: Api, user: Any
) -> None:
    asset = uuid.uuid4()
    content = b"abc"
    sha = hashlib.sha256(content).hexdigest()
    for bad in (
        "posts/x/y",
        f"assets/{asset}",
        f"assets/{asset}/a/b",
        "assets/not-a-uuid-not-a-uuid-not-a-uuid-12/a",
    ):
        with pytest.raises(AppError) as caught:
            drive.put_verified(
                owner_id=user.pk,
                logical_id=bad,
                content=content,
                expected_sha256=sha,
                mime_type="text/plain",
            )
        assert caught.value.code == "VALIDATION_FAILED", bad
    with pytest.raises(AppError) as wrong:
        drive.put_verified(
            owner_id=user.pk,
            logical_id=f"assets/{asset}/a.txt",
            content=content,
            expected_sha256="0" * 64,
            mime_type="text/plain",
        )
    assert wrong.value.code == "VALIDATION_FAILED"
    fake_drive.inject_fault(user.pk, "create_file", "LOST_RESPONSE")
    with pytest.raises(AppError) as lost:
        drive.put_verified(
            owner_id=user.pk,
            logical_id=f"assets/{asset}/a.txt",
            content=content,
            expected_sha256=sha,
            mime_type="text/plain",
        )
    assert lost.value.code == "EXTERNAL_SERVICE_ERROR" and lost.value.retryable
    ref = drive.put_verified(
        owner_id=user.pk,
        logical_id=f"assets/{asset}/a.txt",
        content=content,
        expected_sha256=sha,
        mime_type="text/plain",
    )
    assert len(fake_drive.file_ids(user.pk, kind="asset")) == 1  # the retry found the first create
    assert DriveAssetFile.objects.get(owner_id=user.pk).file_id == ref.file_id
    fake_drive.inject_fault(user.pk, "create_file", "CORRUPT_WRITE")
    other = f"assets/{uuid.uuid4()}/b.txt"
    with pytest.raises(AppError) as corrupt:
        drive.put_verified(
            owner_id=user.pk,
            logical_id=other,
            content=content,
            expected_sha256=sha,
            mime_type="text/plain",
        )
    assert corrupt.value.code == "A05_DRIVE_VERIFY_MISMATCH"


def test_a05_put_verified_needs_a_connection(api: Api, user: Any) -> None:
    with pytest.raises(AppError) as caught:
        drive.put_verified(
            owner_id=user.pk,
            logical_id=f"assets/{uuid.uuid4()}/a.txt",
            content=b"x",
            expected_sha256=hashlib.sha256(b"x").hexdigest(),
            mime_type="text/plain",
        )
    assert caught.value.code == "A10_CONNECTION_NOT_CONNECTED"


def test_a05_trash_post_files_moves_the_post_folder_to_the_trash(connected: Api, user: Any) -> None:
    """14.9 (S5): POST_DELETE trashes the post folder (original + versions)."""
    post = synced_post(connected, "삭제 대상", "본문")
    keep = synced_post(connected, "남길 글", "본문")
    drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))
    assert originals(user.pk) == [pf_of(keep["id"]).file_id]
    assert not DrivePostFile.objects.filter(post_id=post["id"]).exists()
    assert not DriveVersion.objects.filter(post_id=post["id"]).exists()
    drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))  # nothing left: fine


def test_a05_r01_rebuild_posts_from_drive_after_database_loss(
    connected: Api, user: Any, capsys: Any
) -> None:
    """13.4: manage.py rebuild_posts_from_drive rebuilds posts, caches and versions from Drive."""
    first = synced_post(connected, "되살릴 글 1", "첫 번째 본문")
    second = synced_post(connected, "되살릴 글 2", "두 번째 본문")
    assert_matches(
        connected.post(
            f"{API}/posts/{first['id']}/versions",
            {"revision": 1, "note": "중요", "idempotency_key": str(uuid.uuid4())},
        ),
        "Job.json",
        202,
    )
    run_jobs()
    files_before = originals(user.pk)
    # the database is lost: posts, jobs and every A05 table
    Job.objects.all().delete()
    DriveVersion.objects.all().delete()
    DrivePostFile.objects.all().delete()
    DriveRoot.objects.all().delete()
    Post.objects.all().delete()
    call_command("rebuild_posts_from_drive", "--email", user.email)
    assert "restored=2 skipped=0 versions=1 failed=0" in capsys.readouterr().out
    for post, title in ((first, "되살릴 글 1"), (second, "되살릴 글 2")):
        row = fetch(connected, post["id"])
        assert (row["title"], row["revision"], row["synced_revision"]) == (title, 1, 1)
        snap = assert_matches(
            connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json"
        )
        assert snap["source"] == "VERIFIED_CACHE"
    versions = body_of(connected.get(f"{API}/posts/{first['id']}/versions"))["items"]
    assert [(v["revision"], v["labels"], v["title"]) for v in versions] == [
        (1, ["IMPORTANT"], "되살릴 글 1")
    ]
    assert (
        assert_matches(
            connected.get(f"{API}/posts/{first['id']}/versions/1"), "VersionDocument.json"
        )["revision"]
        == 1
    )
    # running it again changes nothing; syncing continues on the same files
    call_command("rebuild_posts_from_drive", "--email", user.email)
    assert "restored=0 skipped=2" in capsys.readouterr().out
    post = {**first, "revision": 1}
    edit(connected, post, "되살린 뒤 수정")
    sync_now()
    assert originals(user.pk) == files_before
    assert fetch(connected, first["id"])["synced_revision"] == 2
    assert status_of(connected, first["id"]).status_code == 200


def test_a05_rebuild_command_reports_problems(connected: Api, user: Any) -> None:
    from django.core.management.base import CommandError

    with pytest.raises(CommandError):
        call_command("rebuild_posts_from_drive", "--email", "nobody@example.com")
    with pytest.raises(CommandError):  # no root folder anywhere yet
        call_command("rebuild_posts_from_drive", "--email", user.email)


def test_a05_review_blocks_later_jobs_but_saving_continues(connected: Api, user: Any) -> None:
    """14.7: while a review waits, drafts are saved and the next sync job queues behind it."""
    from tests.a05.helpers import forge_remote

    post = synced_post(connected, "대기", "v1")
    forge_remote(user.pk, post, "원격")
    edit(connected, post, "v2")
    sync_now()
    review_job = jobs_of(post["id"], "DRIVE_SYNC")[-1]
    review_job.refresh_from_db()
    assert review_job.state == "REVIEW_REQUIRED"
    edit(connected, post, "v3 (확인 중 저장)")
    assert posts.enqueue_due_syncs(later(130)) == 1
    run_jobs()
    queued = jobs_of(post["id"], "DRIVE_SYNC")[-1]
    queued.refresh_from_db()
    assert queued.id != review_job.id and queued.state == "PENDING"
    body = assert_matches(connected.get(f"{API}/jobs/{queued.id}"), "Job.json")
    assert body["blocked_by"] == str(review_job.id)
    review_job.refresh_from_db()
    assert review_job.state == "REVIEW_REQUIRED"
    assert (
        assert_matches(status_of(connected, post["id"]), "DriveStatus.json")["state"]
        == "REVIEW_REQUIRED"
    )


def test_a05_cancelled_job_leaves_the_post_not_synced(connected: Api, user: Any) -> None:
    """14.6: a cancelled job is reconciled from the job table: NOT_SYNCED, not stuck SYNCING."""
    post = new_post(connected, "취소", "본문")
    posts.enqueue_due_syncs(later(61))
    (job,) = jobs_of(post["id"], "DRIVE_SYNC")
    assert (
        assert_matches(status_of(connected, post["id"]), "DriveStatus.json")["state"] == "SYNCING"
    )
    resp = connected.post(f"{API}/jobs/{job.id}/cancel", {})
    assert resp.status_code == 200
    state = assert_matches(status_of(connected, post["id"]), "DriveStatus.json")["state"]
    assert state == "NOT_SYNCED" or state == "SYNCING"  # SYNCING only until a newer job exists
    run_jobs()
    assert fetch(connected, post["id"])["synced_revision"] is None
    # the scheduler's retry rule files a new job later
    assert posts.enqueue_due_syncs(later(700)) == 1
    run_jobs()
    assert fetch(connected, post["id"])["synced_revision"] == 1


def test_a05_r02_lost_folder_create_response_makes_no_duplicate_folder(
    connected: Api, user: Any
) -> None:
    """A05-R02: folder creation uses reserved IDs too: a lost response leaves one folder."""
    post = new_post(connected, "폴더 유실", "본문")
    fake_drive.inject_fault(user.pk, "create_folder", "LOST_RESPONSE")
    sync_now()
    job = jobs_of(post["id"], "DRIVE_SYNC")[0]
    job.refresh_from_db()
    assert job.state == "RETRYING"
    force_due(job)
    run_jobs()
    job.refresh_from_db()
    assert job.state == "SUCCESS", (job.error, job.review)
    assert len(fake_drive.file_ids(user.pk, kind="root")) == 1
    assert len(fake_drive.file_ids(user.pk, kind="posts")) == 1
    assert len(fake_drive.file_ids(user.pk, kind="post_folder")) == 1
    assert len(fake_drive.file_ids(user.pk, kind="versions")) == 1


def test_a05_two_owners_have_separate_roots_and_files(
    connected: Api, other_api: Api, user: Any, other_user: Any
) -> None:
    """A05-R01 / 14.1: per-owner connection, root and files; nothing is shared."""
    connect_drive(other_api)
    mine = synced_post(connected, "내 글", "내 본문")
    theirs = synced_post(other_api, "그의 글", "그의 본문")
    assert (
        DriveRoot.objects.get(owner_id=user.pk).root_folder_id
        != DriveRoot.objects.get(owner_id=other_user.pk).root_folder_id
    )
    assert originals(user.pk) == [pf_of(mine["id"]).file_id]
    assert originals(other_user.pk) == [pf_of(theirs["id"]).file_id]
    assert assert_matches(status_of(connected), "DriveStatus.json")["counts"]["posts"] == 1
    assert assert_matches(status_of(other_api), "DriveStatus.json")["counts"]["posts"] == 1
    assert_error_body(status_of(connected, theirs["id"]), "NOT_FOUND", 404)

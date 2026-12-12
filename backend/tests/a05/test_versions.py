"""A05-R03: preserved versions (AUD-08): create, list, read, restore, abuse cases."""

from __future__ import annotations

import json
import uuid
from typing import Any

from apps.drive import interfaces as drive
from apps.drive.adapters import fake_drive
from apps.drive.models import DriveVersion
from apps.jobs.models import Job
from tests.a03.helpers import Api, body_of, doc_of, fetch, key
from tests.a05.helpers import (
    API,
    edit,
    jobs_of,
    new_post,
    pf_of,
    run_jobs,
    sync_now,
    synced_post,
    versions_files,
)
from tests.helpers import assert_error_body, assert_matches


def mark(
    api: Api, post: dict[str, Any], revision: int, note: str = "", k: str | None = None
) -> Any:
    body: dict[str, Any] = {"revision": revision, "idempotency_key": k or key()}
    if note:
        body["note"] = note
    return api.post(f"{API}/posts/{post['id']}/versions", body)


def test_a05_r03_mark_important_creates_one_immutable_copy(connected: Api, user: Any) -> None:
    """A05-R03: IMPORTANT copy of the current revision; later saves never touch it."""
    post = synced_post(connected, "보존 글", "v1 본문")
    k = key()
    job = assert_matches(mark(connected, post, 1, "처음 완성", k), "Job.json", 202)
    assert job["kind"] == "VERSION_PRESERVE" and job["revision"] == 1
    run_jobs()
    assert Job.objects.get(id=job["id"]).state == "SUCCESS"
    page = assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")
    (item,) = page["items"]
    assert (item["revision"], item["labels"], item["note"], item["title"]) == (
        1,
        ["IMPORTANT"],
        "처음 완성",
        "보존 글",
    )
    (version_file,) = versions_files(user.pk)
    preserved = fake_drive.read_content(user.pk, version_file)
    assert fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or "") == preserved
    assert item["size_bytes"] == len(preserved)
    meta = fake_drive.get_meta(user.pk, version_file)
    assert meta is not None and meta["name"] == "1.json"
    assert meta["parents"] == [pf_of(post["id"]).versions_folder_id]
    # keep editing and syncing: the preserved copy stays byte-identical and unique
    for n in (2, 3):
        edit(connected, post, f"v{n} 본문")
        sync_now()
    assert versions_files(user.pk) == [version_file]
    assert fake_drive.read_content(user.pk, version_file) == preserved
    assert len(fake_drive.get_meta(user.pk, version_file)["revisions"]) == 1  # type: ignore[index]
    # replaying the key returns the same job
    again = assert_matches(mark(connected, post, 1, "처음 완성", k), "Job.json", 202)
    assert again["id"] == job["id"]
    assert_error_body(mark(connected, post, 3, "다른 요청", k), "DUPLICATE_REQUEST", 409)


def test_a05_r03_preview_of_a_preserved_version(connected: Api, user: Any) -> None:
    """A05-R03: GET /versions/{revision} downloads and verifies the immutable snapshot."""
    post = synced_post(connected, "미리보기", "옛 본문")
    mark(connected, post, 1)
    run_jobs()
    edit(connected, post, "새 본문")
    sync_now()
    body = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/versions/1"), "VersionDocument.json"
    )
    assert body["revision"] == 1 and body["labels"] == ["IMPORTANT"]
    assert body["document"]["doc"]["content"][0]["content"][0]["text"] == "옛 본문"
    assert_error_body(connected.get(f"{API}/posts/{post['id']}/versions/2"), "NOT_FOUND", 404)
    # the Drive file vanished -> 502 A05_ORIGINAL_MISSING (truthful, not a 404 of the version)
    (version_file,) = versions_files(user.pk)
    fake_drive.external_edit(user.pk, version_file, b'{"format":"other"}')
    assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/versions/1"), "A05_ORIGINAL_INVALID", 502
    )
    fake_drive.external_delete(user.pk, version_file)
    assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/versions/1"), "A05_ORIGINAL_MISSING", 502
    )


def test_a05_r03_same_revision_important_and_published_share_one_copy(
    connected: Api, user: Any
) -> None:
    """A05-R03: IMPORTANT + PUBLISHED on one revision = one file, two labels."""
    post = synced_post(connected, "두 표시", "본문")
    mark(connected, post, 1, "중요")
    run_jobs()
    job = drive.request_preserve_version(
        owner_id=user.pk,
        post_id=uuid.UUID(post["id"]),
        revision=1,
        label="PUBLISHED",
        idempotency_key=uuid.uuid4(),
    )
    run_jobs()
    assert Job.objects.get(id=job.id).state == "SUCCESS"
    assert len(versions_files(user.pk)) == 1
    page = assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")
    assert [(v["revision"], v["labels"]) for v in page["items"]] == [
        (1, ["IMPORTANT", "PUBLISHED"])
    ]
    assert [v.labels for v in drive.list_versions(user.pk, uuid.UUID(post["id"]))] == [
        ("IMPORTANT", "PUBLISHED")
    ]
    # an active duplicate request is folded into the running job (dedupe_key)
    k1, k2 = uuid.uuid4(), uuid.uuid4()
    a = drive.request_preserve_version(
        owner_id=user.pk,
        post_id=uuid.UUID(post["id"]),
        revision=1,
        label="PUBLISHED",
        idempotency_key=k1,
    )
    b = drive.request_preserve_version(
        owner_id=user.pk,
        post_id=uuid.UUID(post["id"]),
        revision=1,
        label="PUBLISHED",
        idempotency_key=k2,
    )
    assert a.id == b.id


def test_a05_r03_unsynced_current_revision_is_preserved_from_the_pinned_snapshot(
    connected: Api, user: Any
) -> None:
    """A05-R03: the current revision need not be synced; its snapshot is pinned at intake."""
    post = new_post(connected, "미동기화", "아직 Drive에 없음")
    mark(connected, post, 1)
    run_jobs()
    (version_file,) = versions_files(user.pk)
    assert json.loads(fake_drive.read_content(user.pk, version_file))["revision"] == 1
    sync_now()
    assert fetch(connected, post["id"])["synced_revision"] == 1
    assert fake_drive.read_content(user.pk, version_file) == fake_drive.read_content(
        user.pk, pf_of(post["id"]).file_id or ""
    )


def test_a05_r03_only_current_or_preserved_revisions_can_be_preserved(
    connected: Api, user: Any
) -> None:
    """A05-R03: 422 A05_VERSION_NOT_PRESERVABLE for passed or future revisions."""
    post = synced_post(connected, "대상 제한", "v1")
    edit(connected, post, "v2")
    sync_now()
    assert_error_body(mark(connected, post, 1), "A05_VERSION_NOT_PRESERVABLE", 422)  # passed by
    assert_error_body(mark(connected, post, 9), "A05_VERSION_NOT_PRESERVABLE", 422)  # future
    blank = new_post(connected, "빈 글")
    assert_error_body(mark(connected, blank, 0), "A05_VERSION_NOT_PRESERVABLE", 422)
    assert versions_files(user.pk) == []
    # already preserved versions can be re-marked after they are no longer current
    assert_matches(mark(connected, post, 2), "Job.json", 202)
    run_jobs()
    edit(connected, post, "v3")
    sync_now()
    assert_matches(mark(connected, post, 2, "다시"), "Job.json", 202)
    run_jobs()
    assert len(versions_files(user.pk)) == 1


def test_a05_r03_restore_creates_a_new_revision_and_preserves_the_current_one(
    connected: Api, user: Any
) -> None:
    """A05-R03: restore = new revision with the old body; title stays; current is preserved."""
    post = synced_post(connected, "복원 글", "첫 본문")
    mark(connected, post, 1, "되돌릴 곳")
    run_jobs()
    edit(connected, post, "두 번째 본문")
    edit(connected, post, "세 번째 본문")
    sync_now()
    current = fetch(connected, post["id"])
    assert current["revision"] == 3 and current["synced_revision"] == 3
    k = key()
    resp = connected.post(
        f"{API}/posts/{post['id']}/versions/1/restore",
        {"base_revision": 3, "preserve_current": True, "idempotency_key": k},
    )
    job = assert_matches(resp, "Job.json", 202)
    assert job["kind"] == "VERSION_RESTORE"
    run_jobs()
    row = Job.objects.get(id=job["id"])
    assert row.state == "SUCCESS", (row.error, row.review)
    assert row.result_summary["restored_from"] == 1 and row.result_summary["new_revision"] == 4  # type: ignore[index]
    after = fetch(connected, post["id"])
    assert (after["revision"], after["synced_revision"], after["title"]) == (4, 4, "복원 글")
    doc = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/document"), "DocumentSnapshot.json"
    )
    assert doc["document"]["doc"]["content"][0]["content"][0]["text"] == "첫 본문"
    page = assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")
    assert [(v["revision"], v["labels"]) for v in page["items"]] == [
        (3, ["IMPORTANT"]),
        (1, ["IMPORTANT"]),
    ]
    assert page["items"][0]["note"] == "복원 전 자동 보존"
    # the original in Drive is the new revision 4, same file ID
    original = json.loads(fake_drive.read_content(user.pk, pf_of(post["id"]).file_id or ""))
    assert original["revision"] == 4
    # the same key again returns the first job even though the base revision is stale now
    replay = connected.post(
        f"{API}/posts/{post['id']}/versions/1/restore",
        {"base_revision": 3, "preserve_current": True, "idempotency_key": k},
    )
    assert assert_matches(replay, "Job.json", 202)["id"] == job["id"]
    assert_error_body(
        connected.post(
            f"{API}/posts/{post['id']}/versions/1/restore",
            {"base_revision": 3, "preserve_current": False, "idempotency_key": k},
        ),
        "DUPLICATE_REQUEST",
        409,
    )


def test_a05_r03_restore_with_stale_base_revision_is_409(connected: Api, user: Any) -> None:
    """A05-R03: base_revision must be the current revision; nothing is changed."""
    post = synced_post(connected, "낡은 기준", "v1")
    mark(connected, post, 1)
    run_jobs()
    edit(connected, post, "v2")
    sync_now()
    resp = connected.post(
        f"{API}/posts/{post['id']}/versions/1/restore",
        {"base_revision": 1, "idempotency_key": key()},
    )
    err = assert_error_body(resp, "REVISION_CONFLICT", 409)
    assert err["details"]["current_revision"] == 2 and err["details"]["base_revision"] == 1
    assert not jobs_of(post["id"], "VERSION_RESTORE")
    assert fetch(connected, post["id"])["revision"] == 2


def test_a05_r03_restore_without_preserving_and_with_unsynced_current(
    connected: Api, user: Any
) -> None:
    """A05-R03: preserve_current=false adds no copy; an unsynced current revision is synced
    first (sync_current) so nothing is lost."""
    post = synced_post(connected, "미동기화 복원", "v1")
    mark(connected, post, 1)
    run_jobs()
    edit(connected, post, "v2 아직 동기화 전")
    resp = connected.post(
        f"{API}/posts/{post['id']}/versions/1/restore",
        {"base_revision": 2, "preserve_current": False, "idempotency_key": key()},
    )
    job = assert_matches(resp, "Job.json", 202)
    run_jobs()
    row = Job.objects.get(id=job["id"])
    assert row.state == "SUCCESS", (row.error, row.review)
    names = [s.name for s in row.step_records.order_by("finished_at", "pk")]
    assert "sync_current_record" in names and "preserve_current" not in names
    assert names[-1] == "sync_restored_record"
    assert [v.revision for v in DriveVersion.objects.filter(post_id=post["id"])] == [1]
    after = fetch(connected, post["id"])
    assert (after["revision"], after["synced_revision"]) == (3, 3)


def test_a05_r03_restore_abuse_cases(connected: Api, other_api: Api, user: Any) -> None:
    """A05-R03: unknown version 404, trashed post 409, foreign post 404, client cannot file
    VERSION_* through POST /jobs."""
    post = synced_post(connected, "어뷰징", "v1")
    mark(connected, post, 1)
    run_jobs()
    body = {"base_revision": 1, "idempotency_key": key()}
    assert_error_body(
        connected.post(f"{API}/posts/{post['id']}/versions/7/restore", body), "NOT_FOUND", 404
    )
    assert_error_body(
        other_api.post(
            f"{API}/posts/{post['id']}/versions/1/restore", {**body, "idempotency_key": key()}
        ),
        "NOT_FOUND",
        404,
    )
    for kind in ("VERSION_PRESERVE", "VERSION_RESTORE"):
        denied = connected.post(
            f"{API}/jobs",
            {"kind": kind, "post_id": post["id"], "revision": 1, "idempotency_key": key()},
        )
        assert_error_body(denied, "A09_KIND_NOT_CLIENT_REQUESTABLE", 422)
    connected.delete(f"{API}/posts/{post['id']}")
    assert_error_body(
        connected.post(
            f"{API}/posts/{post['id']}/versions/1/restore", {**body, "idempotency_key": key()}
        ),
        "A03_POST_TRASHED",
        409,
    )
    assert_error_body(mark(connected, post, 1), "A03_POST_TRASHED", 409)
    # reading stays possible for a trashed post
    assert_matches(connected.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")


def test_a05_r01_other_users_posts_and_versions_are_404(
    connected: Api, other_api: Api, user: Any
) -> None:
    """A05-R01: owner checks on every A05 operation (AUD-06)."""
    post = synced_post(connected, "남의 글", "본문")
    mark(connected, post, 1)
    run_jobs()
    for method, path, data in (
        ("get", f"{API}/posts/{post['id']}/versions", None),
        ("get", f"{API}/posts/{post['id']}/versions/1", None),
        ("get", f"{API}/posts/{post['id']}/drive/remote", None),
        ("get", f"{API}/storage/drive/status?post_id={post['id']}", None),
        ("post", f"{API}/posts/{post['id']}/versions", {"revision": 1, "idempotency_key": key()}),
        (
            "post",
            f"{API}/posts/{post['id']}/versions/1/restore",
            {"base_revision": 1, "idempotency_key": key()},
        ),
    ):
        resp = getattr(other_api, method)(path, data) if data else getattr(other_api, method)(path)
        assert_error_body(resp, "NOT_FOUND", 404)
    # the foreign user's attempt to sync the post through POST /jobs is also a 404
    edit(connected, post, "수정")
    assert_error_body(
        other_api.post(
            f"{API}/jobs",
            {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 2, "idempotency_key": key()},
        ),
        "NOT_FOUND",
        404,
    )


def test_a05_r03_versions_page_through_cursor(connected: Api, user: Any) -> None:
    """A05-R03: newest first, cursor and limit as for other lists."""
    post = synced_post(connected, "목록", "v1")
    mark(connected, post, 1)
    run_jobs()
    for n in (2, 3):
        edit(connected, post, f"v{n}")
        sync_now()
        mark(connected, post, n)
        run_jobs()
    first = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/versions", limit=2), "VersionPage.json"
    )
    assert [v["revision"] for v in first["items"]] == [3, 2] and first["next_cursor"]
    second = assert_matches(
        connected.get(f"{API}/posts/{post['id']}/versions", limit=2, cursor=first["next_cursor"]),
        "VersionPage.json",
    )
    assert [v["revision"] for v in second["items"]] == [1] and second["next_cursor"] is None
    assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/versions", limit=0), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        connected.get(f"{API}/posts/{post['id']}/versions", cursor="@@"), "VALIDATION_FAILED", 422
    )
    assert body_of(connected.get(f"{API}/posts/{post['id']}/versions"))["items"][0]["revision"] == 3
    assert doc_of("x")

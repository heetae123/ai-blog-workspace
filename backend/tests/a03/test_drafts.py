"""A03-R04: durable draft saving, revisions, snapshots, read cache and read order."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.converter import interfaces as converter
from apps.posts import interfaces
from apps.posts.models import Post, PostReadCache, PostSnapshot
from shared.errors import AppError
from tests.a03.fake_drive import FakeDrive, sync_like_a05
from tests.a03.helpers import (
    Api,
    body_of,
    create_post,
    doc_of,
    document,
    fetch,
    key,
    paragraph,
    save,
)
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"


def put(api: Api, post_id: str, base: int, doc: dict[str, Any], k: str | None = None) -> Any:
    return api.put(
        f"{POSTS}/{post_id}/draft",
        {"base_revision": base, "document": doc, "idempotency_key": k or key()},
    )


def hash_of(doc: dict[str, Any]) -> str:
    return str(
        converter.convert({"source": "JSON", "target": "JSON", "document": doc})["output_hash"]
    )


def snapshots(post_id: str) -> list[int]:
    return list(
        PostSnapshot.objects.filter(post_id=post_id)
        .order_by("revision")
        .values_list("revision", flat=True)
    )


def test_autosave_raises_revision_and_uses_converter_hash(api: Api) -> None:
    """A03-R04: each changed save is revision +1; content_hash is the converter's output_hash."""
    post = create_post(api, "자동 저장")
    doc = doc_of("첫 번째")
    ack = assert_matches(put(api, post["id"], 0, doc), "DraftAck.json")
    assert (ack["revision"], ack["changed"], ack["post_id"]) == (1, True, post["id"])
    assert ack["content_hash"] == hash_of(doc)
    assert "document" not in ack
    second = assert_matches(put(api, post["id"], 1, doc_of("두 번째")), "DraftAck.json")
    assert second["revision"] == 2 and second["content_hash"] != ack["content_hash"]
    current = fetch(api, post["id"])
    assert current["revision"] == 2 and current["content_hash"] == second["content_hash"]
    assert current["updated_at"] == second["saved_at"]
    snap = assert_matches(api.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")
    assert snap["source"] == "DB" and snap["revision"] == 2


def test_unchanged_document_creates_no_revision(api: Api) -> None:
    """A03-R04: the same normalized document is changed=false, even with a stale base_revision."""
    post = create_post(api, "같은 내용")
    doc = doc_of("그대로")
    first = body_of(put(api, post["id"], 0, doc))
    again = assert_matches(put(api, post["id"], 1, doc), "DraftAck.json")
    assert again["changed"] is False and again["revision"] == 1
    assert again["saved_at"] == first["saved_at"] and again["content_hash"] == first["content_hash"]
    stale = assert_matches(put(api, post["id"], 0, doc), "DraftAck.json")  # lost-response resend
    assert stale["changed"] is False and stale["revision"] == 1
    assert fetch(api, post["id"])["revision"] == 1


def test_stale_base_revision_is_409_with_details(api: Api) -> None:
    """A03-R04: a different document on a stale base_revision is REVISION_CONFLICT with
    exact details."""
    post = create_post(api, "충돌")
    save(api, post, doc_of("A"))
    save(api, post, doc_of("B"))
    current = fetch(api, post["id"])
    body = assert_error_body(put(api, post["id"], 1, doc_of("C")), "REVISION_CONFLICT", 409)
    assert body["details"] == {
        "current_revision": 2,
        "current_content_hash": current["content_hash"],
        "current_updated_at": current["updated_at"],
        "base_revision": 1,
    }
    ahead = assert_error_body(put(api, post["id"], 7, doc_of("D")), "REVISION_CONFLICT", 409)
    assert ahead["details"]["base_revision"] == 7
    after = fetch(api, post["id"])
    assert after["revision"] == 2 and after["content_hash"] == current["content_hash"]


def test_idempotency_key_replay_and_mismatch(api: Api) -> None:
    """A03-R04: same key+request replays the first DraftAck even later; other request is 409."""
    post = create_post(api, "키 재전송")
    k = key()
    first = body_of(put(api, post["id"], 0, doc_of("첫 저장"), k))
    save(api, {**post, "revision": 1}, doc_of("다음 저장"))  # revision is now 2
    replay = assert_matches(put(api, post["id"], 0, doc_of("첫 저장"), k), "DraftAck.json")
    assert replay == first and replay["revision"] == 1 and replay["changed"] is True
    assert fetch(api, post["id"])["revision"] == 2
    assert_error_body(put(api, post["id"], 0, doc_of("다른 본문"), k), "DUPLICATE_REQUEST", 409)
    assert_error_body(put(api, post["id"], 2, doc_of("첫 저장"), k), "DUPLICATE_REQUEST", 409)
    # the key is also scoped to the operation
    assert_error_body(
        api.post(POSTS, {"idempotency_key": k, "title": "x"}), "DUPLICATE_REQUEST", 409
    )


def test_invalid_and_oversized_documents_are_rejected(api: Api) -> None:
    """A03-R04: converter validation: 422 A04_DOCUMENT_INVALID, 413 A04_INPUT_TOO_LARGE;
    nothing saved."""
    post = create_post(api, "검증")
    bad = document({"type": "heading", "attrs": {"level": 9}, "content": []})
    body = assert_error_body(put(api, post["id"], 0, bad), "A04_DOCUMENT_INVALID", 422)
    assert body["details"]["violations"]
    wrong_assets = {**doc_of("x"), "asset_ids": [str(uuid.uuid4())]}
    assert_error_body(put(api, post["id"], 0, wrong_assets), "A04_DOCUMENT_INVALID", 422)
    huge = document(paragraph("a" * (2 * 1024 * 1024 + 16)))  # canonical JSON over 2 MiB
    assert_error_body(put(api, post["id"], 0, huge), "A04_INPUT_TOO_LARGE", 413)
    # a request body beyond Django's own cap is the same 413 instead of a server error
    giant = document(paragraph("가" * 800_000))
    assert_error_body(put(api, post["id"], 0, giant), "A04_INPUT_TOO_LARGE", 413)
    assert_error_body(
        api.put(f"{POSTS}/{post['id']}/draft", {"base_revision": 0, "idempotency_key": key()}),
        "VALIDATION_FAILED",
        422,
    )
    assert fetch(api, post["id"])["revision"] == 0 and snapshots(post["id"]) == [0]


def test_document_is_normalized_before_storage(api: Api) -> None:
    """A03-R04: the stored body is the converter's normalized document (marks sorted, defaults)."""
    post = create_post(api, "정규화")
    messy = document(
        {
            "type": "paragraph",
            "content": [
                {
                    "type": "text",
                    "text": "굵은기울임",
                    "marks": [{"type": "italic"}, {"type": "bold"}],
                },
                {"type": "text", "text": "이어짐", "marks": [{"type": "italic"}, {"type": "bold"}]},
            ],
        },
        {"type": "orderedList", "content": [{"type": "listItem", "content": [paragraph("항목")]}]},
    )
    ack = body_of(put(api, post["id"], 0, messy))
    stored = body_of(api.get(f"{POSTS}/{post['id']}/document"))["document"]
    texts = stored["doc"]["content"][0]["content"]
    assert len(texts) == 1 and texts[0]["text"] == "굵은기울임이어짐"  # adjacent text merged
    assert [m["type"] for m in texts[0]["marks"]] == ["bold", "italic"]
    assert stored["doc"]["content"][1]["attrs"] == {"start": 1}
    assert ack["content_hash"] == hash_of(stored)


def test_snapshot_retention_keeps_latest_and_pinned_only(api: Api, user: Any) -> None:
    """A03-R04: only the latest snapshot plus pinned ones survive; pinning is the sync intake."""
    post = create_post(api, "보존 규칙")
    for n in range(1, 4):
        save(api, post, doc_of(f"v{n}"))
    assert snapshots(post["id"]) == [3]
    pid = uuid.UUID(post["id"])
    interfaces.prepare_sync(user.pk, pid, 3)  # what the A05 validator does at intake
    save(api, post, doc_of("v4"))
    save(api, post, doc_of("v5"))
    assert snapshots(post["id"]) == [3, 5]  # pinned 3 survives, 4 was dropped
    row = Post.objects.get(id=pid)
    assert row.sync_enqueued_revision == 3 and row.sync_dirty_since is not None  # v4/v5 dirty again
    original = interfaces.build_original(user.pk, pid, 3)
    assert original is not None and original.revision == 3
    assert interfaces.build_original(user.pk, pid, 4) is None  # no snapshot kept


def test_reconcile_verified_replaces_cache_and_cleans_exact_revision(api: Api, user: Any) -> None:
    """A03-R04: reconcile cleans snapshots <= revision, swaps the cache, keeps newer
    unsynced text."""
    drive = FakeDrive()
    post = create_post(api, "검증 뒤 정리")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("동기화될 본문"))
    interfaces.prepare_sync(user.pk, pid, 1)
    save(api, post, doc_of("동기화 중 입력"))  # revision 2 arrives while 1 is syncing
    original = interfaces.build_original(user.pk, pid, 1)
    assert original is not None
    ref = drive.upload(original)

    with pytest.raises(AppError) as err:
        interfaces.reconcile_verified(user.pk, pid, 1, "0" * 64, ref)
    assert err.value.code == "REVISION_CONFLICT" and err.value.details is not None
    assert (
        snapshots(post["id"]) == [1, 2] and not PostReadCache.objects.filter(post_id=pid).exists()
    )

    interfaces.reconcile_verified(user.pk, pid, 1, original.content_hash, ref)
    assert snapshots(post["id"]) == [2]  # exact: only <= 1 removed; the newer draft is kept
    cache = PostReadCache.objects.get(post_id=pid)
    assert cache.revision == 1 and cache.content_hash == original.content_hash
    assert fetch(api, post["id"])["synced_revision"] == 1
    # newest body still comes from the unsynced snapshot
    assert body_of(api.get(f"{POSTS}/{post['id']}/document"))["source"] == "DB"
    # idempotent
    interfaces.reconcile_verified(user.pk, pid, 1, original.content_hash, ref)
    assert fetch(api, post["id"])["synced_revision"] == 1 and snapshots(post["id"]) == [2]

    # syncing the newest revision leaves the cache as the only copy
    sync_like_a05(user.pk, pid, drive)
    assert snapshots(post["id"]) == []
    snap = assert_matches(api.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")
    assert snap["source"] == "VERIFIED_CACHE" and snap["revision"] == 2
    assert snap["recheck"] == "NOT_RECHECKED" and snap["verified_at"]
    assert snap["document"]["doc"]["content"][0]["content"][0]["text"] == "동기화 중 입력"
    # a new draft after sync goes back to the DB source
    save(api, post, doc_of("싱크 이후"))
    assert body_of(api.get(f"{POSTS}/{post['id']}/document"))["source"] == "DB"
    assert fetch(api, post["id"])["synced_revision"] == 2


def test_cache_is_not_created_before_verification(api: Api, user: Any) -> None:
    """A03-R04: a failed/unverified upload never touches the read cache (AUD-09)."""
    post = create_post(api, "캐시 없음")
    save(api, post, doc_of("아직 검증 안 됨"))
    assert not PostReadCache.objects.filter(post_id=post["id"]).exists()
    assert fetch(api, post["id"])["synced_revision"] is None


def test_read_order_falls_back_to_drive_and_rebuilds_cache(api: Api, user: Any) -> None:
    """A03-R04: with no snapshot and no cache the Drive original is read, verified and cached."""
    drive = FakeDrive()
    interfaces.register_original_store(drive)
    post = create_post(api, "DB 복원")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("Drive에만 남은 본문"))
    sync_like_a05(user.pk, pid, drive)
    PostReadCache.objects.filter(post_id=pid).delete()  # cache lost (e.g. DB restore)
    snap = assert_matches(api.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")
    assert snap["source"] == "DRIVE" and drive.fetches == 1
    assert snap["document"]["doc"]["content"][0]["content"][0]["text"] == "Drive에만 남은 본문"
    assert PostReadCache.objects.filter(post_id=pid, revision=1).exists()
    again = body_of(api.get(f"{POSTS}/{post['id']}/document"))
    assert again["source"] == "VERIFIED_CACHE" and drive.fetches == 1  # cache serves it now


@pytest.mark.parametrize(
    ("failure", "reason"),
    [
        (AppError("A10_CONNECTION_NOT_CONNECTED", 409, "x"), "DRIVE_NOT_CONNECTED"),
        (AppError("A10_CONNECTION_REAUTH_REQUIRED", 409, "x"), "REAUTH_REQUIRED"),
        (AppError("A05_ORIGINAL_MISSING", 502, "x"), "ORIGINAL_MISSING"),
        (AppError("A05_ORIGINAL_INVALID", 502, "x"), "ORIGINAL_MISMATCH"),
        (AppError("A05_DRIVE_API_TIMEOUT", 504, "x", True), "DRIVE_ERROR"),
    ],
)
def test_drive_failure_is_503_document_unavailable(
    api: Api, user: Any, failure: AppError, reason: str
) -> None:
    """A03-R04: only Drive holds the body and it cannot be read -> 503 with details.reason."""
    drive = FakeDrive()
    interfaces.register_original_store(drive)
    post = create_post(api, "읽기 실패")
    save(api, post, doc_of("본문"))
    sync_like_a05(user.pk, uuid.UUID(post["id"]), drive)
    PostReadCache.objects.filter(post_id=post["id"]).delete()
    drive.fail_with = failure
    body = assert_error_body(
        api.get(f"{POSTS}/{post['id']}/document"), "A03_DOCUMENT_UNAVAILABLE", 503
    )
    assert body["details"] == {"reason": reason} and body["retryable"] is True


def test_no_store_or_tampered_original_is_unavailable(api: Api, user: Any) -> None:
    """A03-R04: no OriginalStore registered, or an original that fails verification, is 503."""
    drive = FakeDrive()
    post = create_post(api, "원본 검증")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("진짜 본문"))
    sync_like_a05(user.pk, pid, drive)
    PostReadCache.objects.filter(post_id=pid).delete()
    body = assert_error_body(
        api.get(f"{POSTS}/{post['id']}/document"), "A03_DOCUMENT_UNAVAILABLE", 503
    )
    assert body["details"]["reason"] == "DRIVE_ERROR"  # nothing registered
    interfaces.register_original_store(drive)
    import json as _json

    content, file_id = drive.files[pid]
    forged = _json.loads(content)
    forged["document"] = doc_of("바뀐 본문")
    drive.files[pid] = (_json.dumps(forged).encode(), file_id)
    body = assert_error_body(
        api.get(f"{POSTS}/{post['id']}/document"), "A03_DOCUMENT_UNAVAILABLE", 503
    )
    assert body["details"]["reason"] == "ORIGINAL_MISMATCH"
    assert not PostReadCache.objects.filter(post_id=pid).exists()


@pytest.mark.parametrize(
    ("check", "expected"),
    [("SAME", "RECHECKED"), ("CHANGED", "REMOTE_CHANGED"), ("UNAVAILABLE", "RECHECK_FAILED")],
)
def test_recheck_reports_drive_state_without_changing_cache(
    api: Api, user: Any, check: Any, expected: str
) -> None:
    """A03-R04: recheck=true compares metadata only; the body and the cache are untouched."""
    drive = FakeDrive()
    interfaces.register_original_store(drive)
    post = create_post(api, "재확인")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("본문"))
    sync_like_a05(user.pk, pid, drive)
    before = PostReadCache.objects.get(post_id=pid)
    drive.check_result = check
    snap = assert_matches(
        api.get(f"{POSTS}/{post['id']}/document", recheck="true"), "DocumentSnapshot.json"
    )
    assert snap["source"] == "VERIFIED_CACHE" and snap["recheck"] == expected
    assert snap["document"] == before.document
    assert PostReadCache.objects.get(post_id=pid).verified_at == before.verified_at
    # default: no external call at all
    drive.check_result = "CHANGED"
    assert body_of(api.get(f"{POSTS}/{post['id']}/document"))["recheck"] == "NOT_RECHECKED"


def test_recheck_without_store_still_serves_body(api: Api, user: Any) -> None:
    """A03-R04: recheck cannot reach Drive (no store) -> RECHECK_FAILED, body unchanged."""
    drive = FakeDrive()
    post = create_post(api, "스토어 없음")
    save(api, post, doc_of("본문"))
    sync_like_a05(user.pk, uuid.UUID(post["id"]), drive)
    snap = body_of(api.get(f"{POSTS}/{post['id']}/document", recheck="true"))
    assert snap["recheck"] == "RECHECK_FAILED" and snap["source"] == "VERIFIED_CACHE"


def test_original_file_is_deterministic_and_valid(api: Api, user: Any) -> None:
    """A03-R04: build_original bytes are canonical, repeatable and match the PostOriginal schema."""
    import json as _json

    from tests.helpers import validator

    post = create_post(api, "원본 파일")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("바이트 고정"))
    first = interfaces.build_original(user.pk, pid, 1)
    second = interfaces.build_original(user.pk, pid, 1)
    assert first is not None and first == second
    parsed = _json.loads(first.content)
    validator("PostOriginal.json").validate(parsed)
    assert parsed["content_hash"] == first.content_hash == fetch(api, post["id"])["content_hash"]
    assert parsed["meta"]["title"] == "원본 파일" and first.title == "원본 파일"
    assert first.content == _json.dumps(
        parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    import hashlib

    assert first.file_sha256 == hashlib.sha256(first.content).hexdigest()

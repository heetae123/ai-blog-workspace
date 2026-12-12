"""A03-R03: post management (create, patch, trash, restore, duplicate, flags) and access rules."""

from __future__ import annotations

import time
import uuid
from typing import Any

import pytest

from apps.converter import interfaces as converter
from tests.a03.helpers import Api, body_of, create_post, doc_of, fetch, key, save
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"


def test_create_post_defaults_and_empty_document(api: Api) -> None:
    """A03-R03/R04: a new post is revision 0, DRAFT, empty paragraph, slug from the title."""
    post = assert_matches(
        api.post(POSTS, {"idempotency_key": key(), "title": "  안녕\n세계  "}), "Post.json", 201
    )
    assert post["title"] == "안녕 세계" and post["slug"] == "안녕-세계"
    assert post["revision"] == 0 and post["editing_state"] == "DRAFT"
    assert post["synced_revision"] is None and post["published_revision"] is None
    assert not (post["favorite"] or post["archived"] or post["trashed"])
    snap = assert_matches(api.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")
    assert (
        snap["source"] == "DB" and snap["revision"] == 0 and snap["saved_at"] == post["created_at"]
    )
    assert snap["document"]["doc"]["content"] == [{"type": "paragraph"}]
    expected = converter.convert(
        {"source": "JSON", "target": "JSON", "document": snap["document"]}
    )["output_hash"]
    assert snap["content_hash"] == post["content_hash"] == expected


def test_create_without_title_and_slug_rules(api: Api) -> None:
    """A03-R03: empty title is allowed; slugs are unique per owner case-insensitively with
    -2, -3."""
    untitled = create_post(api)
    assert untitled["title"] == "" and untitled["slug"] == "post"
    assert create_post(api)["slug"] == "post-2"
    assert create_post(api, "Hello World!")["slug"] == "hello-world"
    assert create_post(api, "HELLO world")["slug"] == "hello-world-2"
    assert create_post(api, "***")["slug"] == "post-3"
    long = create_post(api, "가" * 100)
    assert len(long["slug"]) == 60
    assert_error_body(
        api.post(POSTS, {"idempotency_key": key(), "title": "x" * 251}), "VALIDATION_FAILED", 422
    )


def test_create_idempotency(api: Api, other_api: Api) -> None:
    """A03-R03: same key + request returns the first post; same key + other request is 409."""
    k = key()
    first = api.post(POSTS, {"idempotency_key": k, "title": "한 번만"})
    again = api.post(POSTS, {"idempotency_key": k, "title": "한 번만"})
    assert assert_matches(first, "Post.json", 201) == assert_matches(again, "Post.json", 201)
    assert body_of(api.get(POSTS))["items"].__len__() == 1
    assert_error_body(
        api.post(POSTS, {"idempotency_key": k, "title": "다른 요청"}), "DUPLICATE_REQUEST", 409
    )
    # keys are per owner: another user may reuse the same key for a different request
    assert other_api.post(POSTS, {"idempotency_key": k, "title": "남의 글"}).status_code == 201
    # a missing key is invalid
    assert_error_body(api.post(POSTS, {"title": "키 없음"}), "VALIDATION_FAILED", 422)


def test_patch_metadata_raises_revision_and_conflicts(api: Api) -> None:
    """A03-R03/R04: title/slug raise revision once per request; stale base_revision is 409
    with details."""
    post = create_post(api, "처음")
    patched = assert_matches(
        api.patch(
            f"{POSTS}/{post['id']}", {"title": "바뀜", "slug": "new-slug", "base_revision": 0}
        ),
        "Post.json",
    )
    assert (patched["title"], patched["slug"], patched["revision"]) == ("바뀜", "new-slug", 1)
    assert patched["content_hash"] == post["content_hash"]  # metadata does not change the body hash
    assert patched["updated_at"] > post["updated_at"]

    conflict = assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"title": "또 바뀜", "base_revision": 0}),
        "REVISION_CONFLICT",
        409,
    )
    assert conflict["details"] == {
        "current_revision": 1,
        "current_content_hash": patched["content_hash"],
        "current_updated_at": patched["updated_at"],
        "base_revision": 0,
    }
    # identical values with a stale base_revision are "no change", not a conflict
    same = assert_matches(
        api.patch(f"{POSTS}/{post['id']}", {"title": "바뀜", "base_revision": 0}), "Post.json"
    )
    assert same["revision"] == 1 and same["updated_at"] == patched["updated_at"]
    assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"title": "누락"}), "VALIDATION_FAILED", 422
    )
    assert_error_body(api.patch(f"{POSTS}/{post['id']}", {}), "VALIDATION_FAILED", 422)
    assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"nope": 1, "favorite": True}), "VALIDATION_FAILED", 422
    )


def test_patch_keeps_body_in_new_revision(api: Api) -> None:
    """A03-R04: a metadata-only revision copies the body so 'revision N' is one body+meta pair."""
    post = create_post(api, "본문 보존")
    save(api, post, doc_of("보존될 본문"))
    patched = body_of(
        api.patch(f"{POSTS}/{post['id']}", {"title": "제목만 변경", "base_revision": 1})
    )
    snap = body_of(api.get(f"{POSTS}/{post['id']}/document"))
    assert snap["revision"] == patched["revision"] == 2
    assert snap["document"]["doc"]["content"][0]["content"][0]["text"] == "보존될 본문"
    assert snap["content_hash"] == patched["content_hash"]


def test_slug_rules_on_patch(api: Api) -> None:
    """A03-R03: a chosen slug must already be normalized (422) and unique (409), trash included."""
    a = create_post(api, "첫 글")
    b = create_post(api, "둘째 글")
    for bad in ("Has-Upper", "has space", "a_b", "-lead", "x/y"):
        assert_error_body(
            api.patch(f"{POSTS}/{b['id']}", {"slug": bad, "base_revision": 0}),
            "VALIDATION_FAILED",
            422,
        )
    assert_error_body(
        api.patch(f"{POSTS}/{b['id']}", {"slug": a["slug"], "base_revision": 0}),
        "A03_SLUG_CONFLICT",
        409,
    )
    api.delete(f"{POSTS}/{a['id']}")  # a trashed post still holds its slug
    assert_error_body(
        api.patch(f"{POSTS}/{b['id']}", {"slug": a["slug"], "base_revision": 0}),
        "A03_SLUG_CONFLICT",
        409,
    )
    ok = body_of(api.patch(f"{POSTS}/{b['id']}", {"slug": "한글-slug-2", "base_revision": 0}))
    assert ok["slug"] == "한글-slug-2" and ok["revision"] == 1


def test_flags_do_not_touch_revision_or_updated_at(api: Api) -> None:
    """A03-R03: favorite/archived/editing_state change without revision, updated_at or
    base_revision."""
    post = create_post(api, "표시 글")
    save(api, post, doc_of("내용"))
    before = fetch(api, post["id"])
    after = assert_matches(
        api.patch(
            f"{POSTS}/{post['id']}",
            {"favorite": True, "archived": True, "editing_state": "ACTIVE", "base_revision": 99},
        ),
        "Post.json",
    )
    assert (after["favorite"], after["archived"], after["editing_state"]) == (True, True, "ACTIVE")
    assert after["revision"] == before["revision"] and after["updated_at"] == before["updated_at"]
    assert after["content_hash"] == before["content_hash"]
    again = body_of(api.patch(f"{POSTS}/{post['id']}", {"favorite": False}))
    assert again["favorite"] is False and again["revision"] == before["revision"]
    assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"editing_state": "DONE"}), "VALIDATION_FAILED", 422
    )


def test_trash_restore_flow(api: Api) -> None:
    """A03-R03: trash is idempotent and read-only; restore is idempotent; lists reflect it."""
    post = create_post(api, "버릴 글")
    save(api, post, doc_of("본문"))
    assert api.delete(f"{POSTS}/{post['id']}").status_code == 204
    assert api.delete(f"{POSTS}/{post['id']}").status_code == 204  # idempotent
    trashed = assert_matches(api.get(f"{POSTS}/{post['id']}"), "Post.json")
    assert trashed["trashed"] is True and trashed["trashed_at"] and trashed["revision"] == 1
    assert body_of(api.get(POSTS))["items"] == []
    assert [p["id"] for p in body_of(api.get(POSTS, trashed="true"))["items"]] == [post["id"]]
    assert_matches(api.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")  # readable
    # every change is refused while trashed
    assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"favorite": True}), "A03_POST_TRASHED", 409
    )
    assert_error_body(
        api.patch(f"{POSTS}/{post['id']}", {"title": "x", "base_revision": 1}),
        "A03_POST_TRASHED",
        409,
    )
    resp = api.put(
        f"{POSTS}/{post['id']}/draft",
        {"base_revision": 1, "document": doc_of("새 본문"), "idempotency_key": key()},
    )
    assert_error_body(resp, "A03_POST_TRASHED", 409)
    assert_error_body(
        api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": key()}),
        "A03_POST_TRASHED",
        409,
    )
    restored = assert_matches(api.post(f"{POSTS}/{post['id']}/restore"), "Post.json")
    assert restored["trashed"] is False and restored["trashed_at"] is None
    assert restored["revision"] == 1 and restored["updated_at"] == trashed["updated_at"]
    assert assert_matches(api.post(f"{POSTS}/{post['id']}/restore"), "Post.json") == restored
    assert [p["id"] for p in body_of(api.get(POSTS))["items"]] == [post["id"]]


def test_duplicate_is_independent_copy(api: Api) -> None:
    """A03-R03: copy has new id/slug, ' (복사본)' title, same body/category/tags, revision
    1, flags off."""
    cat = body_of(api.post("/api/v1/categories", {"name": "분류"}))
    tag = body_of(api.post("/api/v1/tags", {"name": "태그"}))
    post = create_post(api, "원본 글", category_id=cat["id"], tag_ids=[tag["id"]])
    save(api, post, doc_of("원본 본문"))
    api.patch(
        f"{POSTS}/{post['id']}", {"favorite": True, "archived": True, "editing_state": "ACTIVE"}
    )

    k = key()
    resp = api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": k})
    copy = assert_matches(resp, "Post.json", 201)
    assert copy["id"] != post["id"] and copy["slug"] != post["slug"]
    assert copy["title"] == "원본 글 (복사본)" and copy["revision"] == 1
    assert copy["category_id"] == cat["id"] and copy["tag_ids"] == [tag["id"]]
    assert (copy["favorite"], copy["archived"], copy["editing_state"]) == (False, False, "DRAFT")
    assert copy["synced_revision"] is None and copy["published_revision"] is None
    assert copy["content_hash"] == fetch(api, post["id"])["content_hash"]
    body = body_of(api.get(f"{POSTS}/{copy['id']}/document"))
    assert body["document"]["doc"]["content"][0]["content"][0]["text"] == "원본 본문"

    # replay returns the same copy; no second copy exists
    assert body_of(api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": k})) == copy
    assert (
        len(body_of(api.get(POSTS, archived="false"))["items"]) == 1
    )  # only the copy is non-archived
    # independence: editing the copy leaves the original alone
    save(api, copy, doc_of("복사본만 수정"))
    original = body_of(api.get(f"{POSTS}/{post['id']}/document"))
    assert original["document"]["doc"]["content"][0]["content"][0]["text"] == "원본 본문"
    # same key, different source -> DUPLICATE_REQUEST
    other = create_post(api, "다른 글")
    assert_error_body(
        api.post(f"{POSTS}/{other['id']}/duplicate", {"idempotency_key": k}),
        "DUPLICATE_REQUEST",
        409,
    )


def test_duplicate_title_is_cut_to_250(api: Api) -> None:
    """A03-R03: the copy title is cut at 250 characters."""
    post = create_post(api, "가" * 250)
    copy = body_of(api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": key()}))
    assert len(copy["title"]) == 250


def test_other_users_post_is_404_everywhere(api: Api, other_api: Api) -> None:
    """A03 (AUD-06): another user's post is NOT_FOUND on every endpoint and absent from lists."""
    post = create_post(other_api, "남의 글")
    save(other_api, post, doc_of("비밀 본문"))
    pid = post["id"]
    calls: list[Any] = [
        api.get(f"{POSTS}/{pid}"),
        api.patch(f"{POSTS}/{pid}", {"favorite": True}),
        api.delete(f"{POSTS}/{pid}"),
        api.post(f"{POSTS}/{pid}/restore"),
        api.post(f"{POSTS}/{pid}/duplicate", {"idempotency_key": key()}),
        api.put(
            f"{POSTS}/{pid}/draft",
            {"base_revision": 1, "document": doc_of("침입"), "idempotency_key": key()},
        ),
        api.get(f"{POSTS}/{pid}/document"),
    ]
    for resp in calls:
        assert_error_body(resp, "NOT_FOUND", 404)
    assert body_of(api.get(POSTS))["items"] == []
    assert body_of(api.get(POSTS, q="비밀"))["items"] == []
    assert body_of(api.get("/api/v1/dashboard"))["total"] == 0
    assert fetch(other_api, pid)["revision"] == 1  # untouched
    assert api.get(f"{POSTS}/{uuid.uuid4()}").status_code == 404


def test_authentication_and_csrf_are_enforced(api: Api) -> None:
    """A03: unauthenticated requests are 401, unsafe methods without CSRF are 403 CSRF_FAILED."""
    post = create_post(api, "보호된 글")
    anonymous = Api()
    for resp in (
        anonymous.get(POSTS),
        anonymous.get(f"{POSTS}/{post['id']}"),
        anonymous.get("/api/v1/dashboard"),
        anonymous.get("/api/v1/categories"),
        anonymous.get("/api/v1/tags"),
    ):
        assert_error_body(resp, "AUTH_REQUIRED", 401)
    unsafe: list[Any] = [
        api.post(POSTS, {"idempotency_key": key()}, csrf=False),
        api.patch(f"{POSTS}/{post['id']}", {"favorite": True}, csrf=False),
        api.delete(f"{POSTS}/{post['id']}", csrf=False),
        api.post(f"{POSTS}/{post['id']}/restore", csrf=False),
        api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": key()}, csrf=False),
        api.put(
            f"{POSTS}/{post['id']}/draft",
            {"base_revision": 0, "document": doc_of("x"), "idempotency_key": key()},
            csrf=False,
        ),
        api.post(
            "/api/v1/imports/markdown",
            {"filename": "a.md", "markdown": "x", "idempotency_key": key()},
            csrf=False,
        ),
        api.post("/api/v1/categories", {"name": "x"}, csrf=False),
        api.post("/api/v1/tags", {"name": "x"}, csrf=False),
    ]
    for resp in unsafe:
        assert_error_body(resp, "CSRF_FAILED", 403)
    assert (
        fetch(api, post["id"])["favorite"] is False and fetch(api, post["id"])["trashed"] is False
    )
    assert_error_body(
        api.post(POSTS, {"idempotency_key": key()}, csrf="wrong-token"), "CSRF_FAILED", 403
    )


@pytest.mark.parametrize("bad", ["abc", "1", "yes"])
def test_bad_query_parameters_are_422(api: Api, bad: str) -> None:
    """A03-R02: malformed filters are VALIDATION_FAILED, not silently ignored."""
    assert_error_body(api.get(POSTS, favorite=bad), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(POSTS, category_id=bad), "VALIDATION_FAILED", 422)


def test_updated_at_orders_recent_first(api: Api) -> None:
    """A03-R03: updated_at is the revision time; flags do not move a post in the default list."""
    first = create_post(api, "먼저")
    time.sleep(0.01)
    second = create_post(api, "나중")
    ids = [p["id"] for p in body_of(api.get(POSTS))["items"]]
    assert ids == [second["id"], first["id"]]
    api.patch(f"{POSTS}/{first['id']}", {"favorite": True})
    assert [p["id"] for p in body_of(api.get(POSTS))["items"]] == ids  # unchanged order
    save(api, first, doc_of("수정"))
    assert [p["id"] for p in body_of(api.get(POSTS))["items"]][0] == first["id"]

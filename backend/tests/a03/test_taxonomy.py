"""A03-R01: categories and tags (depth, duplicates, ownership, effects of deletion)."""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest

from apps.posts import taxonomy
from tests.a03.helpers import Api, body_of, create_post, doc_of, fetch, key, save
from tests.helpers import assert_error_body, assert_matches

CAT = "/api/v1/categories"
TAG = "/api/v1/tags"


def category(api: Api, name: str, parent: str | None = None) -> dict[str, Any]:
    resp = api.post(CAT, {"name": name, "parent_id": parent})
    return dict(assert_matches(resp, "Category.json", 201))


def tag(api: Api, name: str) -> dict[str, Any]:
    return dict(assert_matches(api.post(TAG, {"name": name}), "Tag.json", 201))


def test_category_tree_depth_two(api: Api) -> None:
    """A03-R01: parent -> child works, a third level is rejected with A03_CATEGORY_DEPTH."""
    root = category(api, "개발")
    child = category(api, "백엔드", root["id"])
    assert child["parent_id"] == root["id"] and root["parent_id"] is None
    resp = api.post(CAT, {"name": "깊은곳", "parent_id": child["id"]})
    assert_error_body(resp, "A03_CATEGORY_DEPTH", 422)
    page = assert_matches(api.get(CAT), "CategoryPage.json")
    assert [c["name"] for c in page["items"]] == ["개발", "백엔드"]


def test_category_name_conflict_is_normalized_per_parent(api: Api) -> None:
    """A03-R01: same normalized name under one parent conflicts (case, NFKC); other
    parents don't."""
    root = category(api, "Python")
    other = category(api, "Java")
    for variant in ("python", "ＰＹＴＨＯＮ", "  Python "):
        body = assert_error_body(api.post(CAT, {"name": variant}), "A03_NAME_CONFLICT", 409)
        assert body["details"]["existing_id"] == root["id"]
    category(api, "Basics", root["id"])
    category(api, "Basics", other["id"])  # same name, different parent
    assert_error_body(
        api.post(CAT, {"name": "basics", "parent_id": root["id"]}), "A03_NAME_CONFLICT", 409
    )


def test_category_patch_rename_move_and_cycles(api: Api) -> None:
    """A03-R01: PATCH renames and moves; cycles and a parent that has children are refused."""
    a = category(api, "A")
    b = category(api, "B", a["id"])
    c = category(api, "C")
    renamed = assert_matches(api.patch(f"{CAT}/{c['id']}", {"name": "씨"}), "Category.json")
    assert renamed["name"] == "씨"
    moved = assert_matches(api.patch(f"{CAT}/{c['id']}", {"parent_id": a["id"]}), "Category.json")
    assert moved["parent_id"] == a["id"]
    back = assert_matches(api.patch(f"{CAT}/{c['id']}", {"parent_id": None}), "Category.json")
    assert back["parent_id"] is None
    # A has a child: it cannot become a child (also covers the A <-> B cycle)
    assert_error_body(
        api.patch(f"{CAT}/{a['id']}", {"parent_id": b["id"]}), "A03_CATEGORY_DEPTH", 422
    )
    assert_error_body(
        api.patch(f"{CAT}/{a['id']}", {"parent_id": c["id"]}), "A03_CATEGORY_DEPTH", 422
    )
    # itself, and a child as parent of a childless category
    assert_error_body(
        api.patch(f"{CAT}/{c['id']}", {"parent_id": c["id"]}), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        api.patch(f"{CAT}/{c['id']}", {"parent_id": b["id"]}), "A03_CATEGORY_DEPTH", 422
    )
    # moving into a parent that already has that name conflicts
    category(api, "씨", a["id"])
    assert_error_body(
        api.patch(f"{CAT}/{c['id']}", {"name": "씨", "parent_id": a["id"]}),
        "A03_NAME_CONFLICT",
        409,
    )
    assert_error_body(api.patch(f"{CAT}/{c['id']}", {}), "VALIDATION_FAILED", 422)


def test_category_other_users_ids_are_rejected(api: Api, other_api: Api) -> None:
    """A03-R01: another user's category is 404 on PATCH/DELETE and unusable as parent or
    post category."""
    theirs = category(other_api, "남의 분류")
    mine = category(api, "내 분류")
    assert_error_body(api.patch(f"{CAT}/{theirs['id']}", {"name": "x"}), "NOT_FOUND", 404)
    assert_error_body(api.delete(f"{CAT}/{theirs['id']}"), "NOT_FOUND", 404)
    assert_error_body(
        api.post(CAT, {"name": "하위", "parent_id": theirs["id"]}), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        api.patch(f"{CAT}/{mine['id']}", {"parent_id": theirs["id"]}), "VALIDATION_FAILED", 422
    )
    post = create_post(api, "내 글")
    resp = api.patch(
        f"/api/v1/posts/{post['id']}", {"category_id": theirs["id"], "base_revision": 0}
    )
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert [c["name"] for c in body_of(other_api.get(CAT))["items"]] == ["남의 분류"]


def test_category_delete_rules_and_effect_on_posts(api: Api) -> None:
    """A03-R01: children block deletion; posts become uncategorized with revision +1
    (trash: none)."""
    root = category(api, "루트")
    child = category(api, "자식", root["id"])
    body = assert_error_body(api.delete(f"{CAT}/{root['id']}"), "A03_CATEGORY_NOT_EMPTY", 409)
    assert body["details"]["child_count"] == 1

    live = create_post(api, "살아있는 글", category_id=child["id"])
    gone = create_post(api, "버린 글", category_id=child["id"])
    assert api.delete(f"/api/v1/posts/{gone['id']}").status_code == 204
    counts = body_of(api.get(CAT))["items"]
    assert {c["name"]: c["post_count"] for c in counts} == {"루트": 0, "자식": 1}  # trash excluded

    assert api.delete(f"{CAT}/{child['id']}").status_code == 204
    after = fetch(api, live["id"])
    assert after["category_id"] is None and after["revision"] == live["revision"] + 1
    trashed = fetch(api, gone["id"])
    assert trashed["category_id"] is None and trashed["revision"] == gone["revision"]
    restored = body_of(api.post(f"/api/v1/posts/{gone['id']}/restore"))
    assert restored["category_id"] is None and restored["revision"] == gone["revision"]
    assert api.delete(f"{CAT}/{root['id']}").status_code == 204
    assert_error_body(api.delete(f"{CAT}/{root['id']}"), "NOT_FOUND", 404)


def test_category_limit_and_name_validation(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """A03-R01: per-owner limit is 422 A03_LIMIT_EXCEEDED; empty and 101-char names are 422."""
    monkeypatch.setattr(taxonomy, "MAX_CATEGORIES", 2)
    category(api, "하나")
    category(api, "둘")
    body = assert_error_body(api.post(CAT, {"name": "셋"}), "A03_LIMIT_EXCEEDED", 422)
    assert body["details"]["limit"] == 2
    assert_error_body(api.post(CAT, {"name": "   "}), "VALIDATION_FAILED", 422)
    assert_error_body(api.post(CAT, {"name": "가" * 101}), "VALIDATION_FAILED", 422)
    assert_error_body(api.post(CAT, {"name": "x", "extra": 1}), "VALIDATION_FAILED", 422)


def test_category_and_tag_lists_paginate_in_name_order(api: Api) -> None:
    """A03-R01: flat list ordered by normalized name, cursor pages without gaps or repeats."""
    for name in ("d", "B", "a", "C"):
        category(api, name)
        tag(api, name)
    for base in (CAT, TAG):
        first = assert_matches(
            api.get(base, limit=3), "CategoryPage.json" if base == CAT else "TagPage.json"
        )
        assert [i["name"] for i in first["items"]] == ["a", "B", "C"] and first["next_cursor"]
        second = body_of(api.get(base, limit=3, cursor=first["next_cursor"]))
        assert [i["name"] for i in second["items"]] == ["d"] and second["next_cursor"] is None
    assert_error_body(api.get(CAT, limit=0), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(CAT, cursor="not-a-cursor"), "VALIDATION_FAILED", 422)


def test_tag_normalization_and_collisions(api: Api) -> None:
    """A03-R01: '#', NFKC, case and spacing collapse into one tag; comma and length rules."""
    first = tag(api, "#Python")
    assert first["name"] == "Python"
    for variant in ("python", "  ＰＹＴＨＯＮ ", "##python", "# python"):
        body = assert_error_body(api.post(TAG, {"name": variant}), "A03_NAME_CONFLICT", 409)
        assert body["details"]["existing_id"] == first["id"]
    spaced = tag(api, "machine   learning")
    assert spaced["name"] == "machine learning"
    assert_error_body(api.post(TAG, {"name": "machine learning"}), "A03_NAME_CONFLICT", 409)
    assert_error_body(api.post(TAG, {"name": "a,b"}), "VALIDATION_FAILED", 422)
    assert_error_body(api.post(TAG, {"name": "#"}), "VALIDATION_FAILED", 422)
    assert_error_body(api.post(TAG, {"name": "t" * 101}), "VALIDATION_FAILED", 422)


def test_tag_rename_delete_and_post_effects(api: Api, other_api: Api) -> None:
    """A03-R01: rename keeps revisions; delete removes the tag from posts (revision +1)."""
    keep = tag(api, "유지")
    drop = tag(api, "삭제")
    post = create_post(api, "태그 글", tag_ids=[keep["id"], drop["id"]])
    assert set(post["tag_ids"]) == {keep["id"], drop["id"]}
    renamed = assert_matches(api.patch(f"{TAG}/{drop['id']}", {"name": "새이름"}), "Tag.json")
    assert renamed["name"] == "새이름" and renamed["post_count"] == 1
    assert fetch(api, post["id"])["revision"] == post["revision"]  # rename: no revision
    assert_error_body(api.patch(f"{TAG}/{drop['id']}", {"name": "유지"}), "A03_NAME_CONFLICT", 409)
    assert api.patch(f"{TAG}/{drop['id']}", {"name": "새이름"}).status_code == 200  # same tag

    assert_error_body(other_api.delete(f"{TAG}/{drop['id']}"), "NOT_FOUND", 404)
    assert_error_body(other_api.patch(f"{TAG}/{drop['id']}", {"name": "x"}), "NOT_FOUND", 404)
    assert api.delete(f"{TAG}/{drop['id']}").status_code == 204
    after = fetch(api, post["id"])
    assert after["tag_ids"] == [keep["id"]] and after["revision"] == post["revision"] + 1
    assert_error_body(api.delete(f"{TAG}/{drop['id']}"), "NOT_FOUND", 404)


def test_post_tag_references_are_validated(api: Api, other_api: Api) -> None:
    """A03-R01: unknown or foreign tag ids and more than 20 tags are 422."""
    theirs = tag(other_api, "남의태그")
    resp = api.post("/api/v1/posts", {"idempotency_key": key(), "tag_ids": [theirs["id"]]})
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    resp = api.post("/api/v1/posts", {"idempotency_key": key(), "tag_ids": [str(uuid.uuid4())]})
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    many = [tag(api, f"t{i}")["id"] for i in range(21)]
    resp = api.post("/api/v1/posts", {"idempotency_key": key(), "tag_ids": many})
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    resp = api.post("/api/v1/posts", {"idempotency_key": key(), "tag_ids": [many[0], many[0]]})
    assert_error_body(resp, "VALIDATION_FAILED", 422)


def test_tag_limit(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """A03-R01: per-owner tag limit."""
    monkeypatch.setattr(taxonomy, "MAX_TAGS", 1)
    tag(api, "하나")
    assert_error_body(api.post(TAG, {"name": "둘"}), "A03_LIMIT_EXCEEDED", 422)


def test_category_and_tag_changes_create_snapshots_with_current_meta(api: Api) -> None:
    """A03-R01/R04: a revision caused by deleting a tag keeps the body and records the new meta."""
    t = tag(api, "곧삭제")
    post = create_post(api, "본문 있는 글", tag_ids=[t["id"]])
    save(api, post, doc_of("본문 유지"))
    api.delete(f"{TAG}/{t['id']}")
    snap = json.loads(api.get(f"/api/v1/posts/{post['id']}/document").content)
    assert snap["revision"] == 2 and snap["source"] == "DB"
    assert snap["document"]["doc"]["content"][0]["content"][0]["text"] == "본문 유지"
    from apps.posts.models import PostSnapshot

    meta = PostSnapshot.objects.get(post_id=post["id"], revision=2).meta
    assert meta["tags"] == []

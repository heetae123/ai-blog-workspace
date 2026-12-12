"""A08-R01: manual relations (types, direction, normalization, duplicates, isolation, limits)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.graph import relations as relation_service
from tests.a03.helpers import Api
from tests.a08.helpers import POSTS, REL, posts, relate
from tests.helpers import assert_error_body, assert_matches


@pytest.mark.parametrize(
    ("type_", "directed"),
    [("PRE_REQUISITE", True), ("SUBCONCEPT", True), ("TOOL", True), ("RELATED", False)],
)
def test_a08_r01_four_types(api: Api, type_: str, directed: bool) -> None:
    """A08-R01: each type is created; directed flag and titles are set."""
    a, b = posts(api, "글 A", "글 B")
    rel = relate(api, a, b, type_, label="  라벨 ", note="메모")
    assert rel["directed"] is directed
    assert rel["label"] == "라벨" and rel["note"] == "메모"
    assert {rel["source_title"], rel["target_title"]} == {"글 A", "글 B"}
    if directed:
        assert (rel["source_id"], rel["target_id"]) == (a["id"], b["id"])


def test_a08_r01_related_is_normalized_and_deduplicated(api: Api) -> None:
    """A08-R01: RELATED stores the smaller UUID first; the reversed request is a duplicate."""
    a, b = posts(api, "A", "B")
    first = relate(api, b, a, "RELATED")
    assert first["source_id"] < first["target_id"]
    resp = api.post(REL, {"source_id": a["id"], "target_id": b["id"], "type": "RELATED"})
    body = assert_error_body(resp, "A08_RELATION_DUPLICATE", 409)
    assert body["details"]["existing_id"] == first["id"]


def test_a08_r01_self_relation_is_422(api: Api) -> None:
    """A08-R01: A08_SELF_RELATION."""
    (a,) = posts(api, "A")
    resp = api.post(REL, {"source_id": a["id"], "target_id": a["id"], "type": "TOOL"})
    assert_error_body(resp, "A08_SELF_RELATION", 422)


def test_a08_r01_duplicates_and_allowed_pairs(api: Api) -> None:
    """A08-R01: same directed triple is 409; reverse direction and other types may coexist."""
    a, b = posts(api, "A", "B")
    first = relate(api, a, b, "PRE_REQUISITE")
    resp = api.post(REL, {"source_id": a["id"], "target_id": b["id"], "type": "PRE_REQUISITE"})
    assert assert_error_body(resp, "A08_RELATION_DUPLICATE", 409)["details"] == {
        "existing_id": first["id"]
    }
    relate(api, b, a, "PRE_REQUISITE")  # cycle allowed
    relate(api, a, b, "TOOL")  # other type allowed


def test_a08_r01_concurrent_insert_hits_unique_constraint(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A08-R01: if two requests race past the existence check, the unique constraint decides."""
    a, b = posts(api, "A", "B")
    first = relate(api, a, b, "TOOL")
    real = relation_service._existing
    calls = {"n": 0}

    def racing(*args: Any) -> Any:
        calls["n"] += 1
        return None if calls["n"] == 1 else real(*args)

    monkeypatch.setattr(relation_service, "_existing", racing)
    resp = api.post(REL, {"source_id": a["id"], "target_id": b["id"], "type": "TOOL"})
    body = assert_error_body(resp, "A08_RELATION_DUPLICATE", 409)
    assert body["details"]["existing_id"] == first["id"]


def test_a08_r01_foreign_missing_and_trashed_posts(api: Api, other_api: Api) -> None:
    """A08-R01: other user's or unknown post 404; trashed post 409 A03_POST_TRASHED."""
    a, b = posts(api, "A", "B")
    (foreign,) = posts(other_api, "남의 글")
    for target in (foreign["id"], str(uuid.uuid4())):
        resp = api.post(REL, {"source_id": a["id"], "target_id": target, "type": "RELATED"})
        assert_error_body(resp, "NOT_FOUND", 404)
    api.delete(f"{POSTS}/{b['id']}")
    resp = api.post(REL, {"source_id": a["id"], "target_id": b["id"], "type": "RELATED"})
    assert_error_body(resp, "A03_POST_TRASHED", 409)


def test_a08_r01_validation(api: Api) -> None:
    """A08-R01: bad type, long label/note, unknown field, blank -> null."""
    a, b = posts(api, "A", "B")
    base = {"source_id": a["id"], "target_id": b["id"]}
    for bad in (
        {"type": "NOPE"},
        {"type": "TOOL", "label": "가" * 51},
        {"type": "TOOL", "note": "가" * 501},
        {"type": "TOOL", "extra": 1},
    ):
        assert_error_body(api.post(REL, {**base, **bad}), "VALIDATION_FAILED", 422)
    rel = relate(api, a, b, "TOOL", label="   ", note="")
    assert rel["label"] is None and rel["note"] is None


def test_a08_r01_patch_fields_and_reverse(api: Api) -> None:
    """A08-R01: PATCH changes label/note/type; reverse swaps; RELATED cannot reverse."""
    a, b = posts(api, "A", "B")
    rel = relate(api, a, b, "PRE_REQUISITE", label="x")
    url = f"{REL}/{rel['id']}"
    patched = assert_matches(api.patch(url, {"label": None, "note": " 메모 "}), "Relation.json")
    assert patched["label"] is None and patched["note"] == "메모"
    assert patched["updated_at"] >= rel["updated_at"]
    flipped = assert_matches(api.patch(url, {"reverse": True}), "Relation.json")
    assert (flipped["source_id"], flipped["target_id"]) == (b["id"], a["id"])
    assert flipped["source_title"] == "B"
    related = assert_matches(api.patch(url, {"type": "RELATED"}), "Relation.json")
    assert related["directed"] is False and related["source_id"] < related["target_id"]
    assert_error_body(api.patch(url, {"reverse": True}), "VALIDATION_FAILED", 422)
    assert_error_body(api.patch(url, {}), "VALIDATION_FAILED", 422)
    assert_error_body(api.patch(url, {"reverse": False}), "VALIDATION_FAILED", 422)
    assert_error_body(api.patch(url, {"source_id": b["id"]}), "VALIDATION_FAILED", 422)
    both = assert_matches(api.patch(url, {"type": "TOOL", "reverse": True}), "Relation.json")
    assert both["type"] == "TOOL" and both["directed"] is True


def test_a08_r01_patch_collision_is_409(api: Api) -> None:
    """A08-R01: a change that equals another relation is 409 with existing_id."""
    a, b = posts(api, "A", "B")
    r1 = relate(api, a, b, "PRE_REQUISITE")
    r2 = relate(api, b, a, "PRE_REQUISITE")
    body = assert_error_body(
        api.patch(f"{REL}/{r2['id']}", {"reverse": True}), "A08_RELATION_DUPLICATE", 409
    )
    assert body["details"]["existing_id"] == r1["id"]
    r3 = relate(api, a, b, "RELATED")
    body = assert_error_body(
        api.patch(f"{REL}/{r1['id']}", {"type": "RELATED"}), "A08_RELATION_DUPLICATE", 409
    )
    assert body["details"]["existing_id"] == r3["id"]
    # a patch that changes nothing about the key never collides with itself
    assert_matches(api.patch(f"{REL}/{r1['id']}", {"label": "same"}), "Relation.json")


def test_a08_r01_delete_and_repeat(api: Api) -> None:
    """A08-R01: DELETE is 204 and a repeat is 404; the other post stays."""
    a, b = posts(api, "A", "B")
    rel = relate(api, a, b, "TOOL")
    assert api.delete(f"{REL}/{rel['id']}").status_code == 204
    assert_error_body(api.delete(f"{REL}/{rel['id']}"), "NOT_FOUND", 404)
    assert_matches(api.get(f"{POSTS}/{b['id']}"), "Post.json")


def test_a08_r01_other_user_cannot_touch_relation(api: Api, other_api: Api) -> None:
    """A08-R01: owner isolation on PATCH/DELETE/list is 404, not 403."""
    a, b = posts(api, "A", "B")
    rel = relate(api, a, b, "TOOL")
    assert_error_body(other_api.patch(f"{REL}/{rel['id']}", {"label": "x"}), "NOT_FOUND", 404)
    assert_error_body(other_api.delete(f"{REL}/{rel['id']}"), "NOT_FOUND", 404)
    assert assert_matches(other_api.get(REL), "RelationPage.json")["items"] == []
    assert_error_body(other_api.get(REL, post_id=a["id"]), "NOT_FOUND", 404)
    assert len(assert_matches(api.get(REL), "RelationPage.json")["items"]) == 1


def test_a08_r01_csrf_and_auth(api: Api) -> None:
    """A08-R01: mutations need the CSRF token; anonymous requests are 401."""
    a, b = posts(api, "A", "B")
    payload = {"source_id": a["id"], "target_id": b["id"], "type": "TOOL"}
    assert_error_body(api.post(REL, payload, csrf=False), "CSRF_FAILED", 403)
    rel = relate(api, a, b, "TOOL")
    assert_error_body(api.delete(f"{REL}/{rel['id']}", csrf=False), "CSRF_FAILED", 403)
    assert_error_body(
        api.patch(f"{REL}/{rel['id']}", {"label": "x"}, csrf=False), "CSRF_FAILED", 403
    )
    anon = Api()
    assert_error_body(anon.get(REL), "AUTH_REQUIRED", 401)
    assert_error_body(anon.get("/api/v1/graph"), "AUTH_REQUIRED", 401)
    assert_error_body(anon.post(REL, payload), "AUTH_REQUIRED", 401)


def test_a08_r01_limits(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """A08-R01: per-post and per-owner limits are 422 A08_LIMIT_EXCEEDED with details.limit."""
    a, b, c, d = posts(api, "A", "B", "C", "D")
    monkeypatch.setattr(relation_service, "POST_LIMIT", 2)
    relate(api, a, b)
    relate(api, a, c)
    resp = api.post(REL, {"source_id": d["id"], "target_id": a["id"], "type": "RELATED"})
    assert assert_error_body(resp, "A08_LIMIT_EXCEEDED", 422)["details"] == {"limit": 2}
    monkeypatch.setattr(relation_service, "POST_LIMIT", 200)
    monkeypatch.setattr(relation_service, "OWNER_LIMIT", 2)
    resp = api.post(REL, {"source_id": c["id"], "target_id": d["id"], "type": "RELATED"})
    assert assert_error_body(resp, "A08_LIMIT_EXCEEDED", 422)["details"] == {"limit": 2}

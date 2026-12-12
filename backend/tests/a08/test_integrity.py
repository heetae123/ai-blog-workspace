"""A08-R04: trash/restore visibility, title changes, archived posts, permanent deletion."""

from __future__ import annotations

import uuid

from apps.graph import interfaces
from tests.a03.helpers import Api, body_of, fetch
from tests.a08.helpers import POSTS, REL, graph, node_ids, posts, relate
from tests.helpers import assert_error_body, assert_matches


def test_a08_r04_trash_hides_and_restore_shows(api: Api) -> None:
    """A08-R04: trashed post and its relations vanish; restore brings them back."""
    a, b, c = posts(api, "A", "B", "C")
    ab = relate(api, a, b, "TOOL")
    relate(api, b, c, "RELATED")
    api.delete(f"{POSTS}/{b['id']}")
    body = graph(api, include_isolated="true")
    assert b["id"] not in node_ids(body) and body["edges"] == [] and body["total_edges"] == 0
    assert assert_matches(api.get(REL), "RelationPage.json")["items"] == []
    assert assert_matches(api.get(REL, post_id=a["id"]), "RelationPage.json")["items"] == []
    # the hidden relation can still be changed or removed by id
    patched = assert_matches(api.patch(f"{REL}/{ab['id']}", {"label": "숨김"}), "Relation.json")
    assert patched["target_title"] == "B"
    assert_matches(api.post(f"{POSTS}/{b['id']}/restore"), "Post.json")
    body = graph(api)
    assert b["id"] in node_ids(body) and body["total_edges"] == 2
    assert len(assert_matches(api.get(REL), "RelationPage.json")["items"]) == 2


def test_a08_r04_deleted_post_disappears_from_center_graph(api: Api) -> None:
    """A08-R04: a trashed neighbour is not walked through."""
    a, b, c = posts(api, "A", "B", "C")
    relate(api, a, b, "TOOL")
    relate(api, b, c, "TOOL")
    api.delete(f"{POSTS}/{b['id']}")
    assert node_ids(graph(api, post_id=a["id"], depth=3)) == [a["id"]]


def test_a08_r04_title_change_keeps_ids(api: Api) -> None:
    """A08-R04: the relation follows the UUID; titles are read at query time."""
    a, b = posts(api, "옛 제목", "B")
    rel = relate(api, a, b, "PRE_REQUISITE")
    resp = api.patch(f"{POSTS}/{a['id']}", {"title": "새 제목", "base_revision": a["revision"]})
    assert resp.status_code == 200, resp.content
    page = assert_matches(api.get(REL), "RelationPage.json")
    assert page["items"][0]["id"] == rel["id"] and page["items"][0]["source_title"] == "새 제목"
    body = graph(api)
    assert body["edges"][0]["source_title"] == "새 제목"
    assert {n["id"]: n["title"] for n in body["nodes"]}[a["id"]] == "새 제목"
    assert fetch(api, a["id"])["id"] == a["id"]


def test_a08_r04_archived_nodes(api: Api) -> None:
    """A08-R04: archived posts show (archived=true) by default and can be excluded."""
    a, b = posts(api, "A", "B")
    relate(api, a, b, "RELATED")
    assert api.patch(f"{POSTS}/{b['id']}", {"archived": True}).status_code == 200
    body = graph(api)
    assert {n["id"]: n["archived"] for n in body["nodes"]} == {a["id"]: False, b["id"]: True}
    without = graph(api, include_archived="false")
    assert without["nodes"] == [] and without["edges"] == []
    centered = graph(api, post_id=b["id"], include_archived="false")
    assert node_ids(centered) == [b["id"], a["id"]]  # the center itself always stays


def test_a08_r04_node_flags(api: Api) -> None:
    """A08-R04: GraphNode carries editing state and the slug, not the body."""
    a, b = posts(api, "A", "B")
    relate(api, a, b, "TOOL")
    assert api.patch(f"{POSTS}/{a['id']}", {"editing_state": "ACTIVE"}).status_code == 200
    node = {n["id"]: n for n in graph(api)["nodes"]}[a["id"]]
    assert node["editing_state"] == "ACTIVE" and node["published_current"] is False
    assert node["slug"] == fetch(api, a["id"])["slug"] and node["category_id"] is None


def test_a08_r04_delete_post_relations_interface(api: Api, user: object, other_api: Api) -> None:
    """A08-R04: delete_post_relations removes only that post's relations; counts match."""
    a, b, c = posts(api, "A", "B", "C")
    relate(api, a, b, "TOOL")
    relate(api, c, a, "RELATED")
    keep = relate(api, b, c, "TOOL")
    owner_id = uuid.UUID(body_of(api.get("/api/v1/auth/me"))["id"])
    assert interfaces.post_relation_count(owner_id, uuid.UUID(a["id"])) == 2
    api.delete(f"{POSTS}/{a['id']}")
    assert interfaces.post_relation_count(owner_id, uuid.UUID(a["id"])) == 2  # hidden, not gone
    assert interfaces.delete_post_relations(uuid.UUID(other_id(other_api)), uuid.UUID(a["id"])) == 0
    assert interfaces.delete_post_relations(owner_id, uuid.UUID(a["id"])) == 2
    assert interfaces.post_relation_count(owner_id, uuid.UUID(a["id"])) == 0
    assert interfaces.delete_post_relations(owner_id, uuid.UUID(a["id"])) == 0
    page = assert_matches(api.get(REL), "RelationPage.json")
    assert [r["id"] for r in page["items"]] == [keep["id"]]
    assert_matches(api.get(f"{POSTS}/{b['id']}"), "Post.json")


def other_id(api: Api) -> str:
    return str(body_of(api.get("/api/v1/auth/me"))["id"])


def test_a08_r04_unknown_relation_id(api: Api) -> None:
    """A08-R04: unknown ids are 404 for PATCH and DELETE."""
    ghost = f"{REL}/{uuid.uuid4()}"
    assert_error_body(api.patch(ghost, {"label": "x"}), "NOT_FOUND", 404)
    assert_error_body(api.delete(ghost), "NOT_FOUND", 404)

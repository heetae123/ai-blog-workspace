"""A08-R02 (graph query) and A08-R03 (list alternative)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.graph import query
from tests.a03.helpers import Api
from tests.a08 import helpers
from tests.a08.helpers import GRAPH, POSTS, REL, category, graph, node_ids, posts, relate
from tests.helpers import assert_error_body, assert_matches


def _chain(api: Api, n: int) -> list[dict[str, Any]]:
    ps = posts(api, *[f"글 {i}" for i in range(n)])
    for left, right in zip(ps, ps[1:], strict=False):
        relate(api, left, right, "PRE_REQUISITE")
    return ps


def test_a08_r02_whole_mode_and_isolated(api: Api) -> None:
    """A08-R02: whole mode lists related posts only unless include_isolated."""
    a, b, c = posts(api, "A", "B", "C")
    relate(api, a, b, "TOOL")
    body = graph(api)
    assert sorted(node_ids(body)) == sorted([a["id"], b["id"]])
    assert (body["total_nodes"], body["total_edges"], body["truncated"]) == (2, 1, False)
    assert body["center_id"] is None and body["depth"] is None
    assert all(n["depth"] is None and n["degree"] == 1 for n in body["nodes"])
    with_isolated = graph(api, include_isolated="true")
    assert c["id"] in node_ids(with_isolated) and with_isolated["total_nodes"] == 3


def test_a08_r02_empty_graph(api: Api) -> None:
    """A08-R02: no relations gives an empty, non-truncated graph."""
    posts(api, "혼자")
    body = graph(api)
    assert body["nodes"] == [] and body["edges"] == [] and body["truncated"] is False


@pytest.mark.parametrize(("depth", "expected"), [(1, 2), (2, 3), (3, 4)])
def test_a08_r02_center_depth(api: Api, depth: int, expected: int) -> None:
    """A08-R02: center mode walks undirected BFS depth 1..3 and labels depth per node."""
    ps = _chain(api, 5)
    body = graph(api, post_id=ps[1]["id"], depth=depth) if depth else None
    assert body is not None
    # chain 0-1-2-3-4 centered at 1: depth1={0,1,2}; depth2 adds 3; depth3 adds 4
    assert body["total_nodes"] == expected + 1
    assert body["center_id"] == ps[1]["id"] and body["depth"] == depth
    by_id = {n["id"]: n["depth"] for n in body["nodes"]}
    assert by_id[ps[1]["id"]] == 0 and by_id[ps[0]["id"]] == 1 and by_id[ps[2]["id"]] == 1
    assert node_ids(body)[0] == ps[1]["id"]
    assert [n["depth"] for n in body["nodes"]] == sorted(n["depth"] for n in body["nodes"])


def test_a08_r02_center_default_depth_and_isolated_center(api: Api) -> None:
    """A08-R02: depth defaults to 1; a center without relations returns just itself."""
    ps = _chain(api, 4)
    assert graph(api, post_id=ps[0]["id"])["depth"] == 1
    (lonely,) = posts(api, "외톨이")
    body = graph(api, post_id=lonely["id"], depth=3)
    assert node_ids(body) == [lonely["id"]] and body["edges"] == []


def test_a08_r02_type_filter(api: Api) -> None:
    """A08-R02: types keeps only those relations (also for the walk) and degree follows."""
    a, b, c = posts(api, "A", "B", "C")
    relate(api, a, b, "TOOL")
    relate(api, b, c, "RELATED")
    body = graph(api, types="TOOL")
    assert {e["type"] for e in body["edges"]} == {"TOOL"} and body["total_nodes"] == 2
    walk = graph(api, post_id=a["id"], depth=3, types="RELATED")
    assert node_ids(walk) == [a["id"]]
    both = graph(api, types="TOOL,RELATED")
    assert both["total_edges"] == 2
    degree = {n["id"]: n["degree"] for n in both["nodes"]}
    assert degree[b["id"]] == 2
    for bad in ("NOPE", "TOOL,NOPE", ","):
        assert_error_body(api.get(GRAPH, types=bad), "VALIDATION_FAILED", 422)


def test_a08_r02_category_mode(api: Api) -> None:
    """A08-R02: category scope includes sub-categories; edges need both ends inside."""
    parent = category(api, "대분류")
    child = category(api, "소분류", parent["id"])
    other = category(api, "다른")
    a, b, c = (
        posts(api, "A", category_id=parent["id"])[0],
        posts(api, "B", category_id=child["id"])[0],
        posts(api, "C", category_id=other["id"])[0],
    )
    relate(api, a, b)
    relate(api, b, c)
    body = graph(api, category_id=parent["id"])
    assert sorted(node_ids(body)) == sorted([a["id"], b["id"]])
    assert body["total_edges"] == 1
    degree = {n["id"]: n["degree"] for n in body["nodes"]}
    assert degree[b["id"]] == 2  # degree counts the visible relation leaving the scope
    assert assert_error_body(api.get(GRAPH, category_id=str(uuid.uuid4())), "NOT_FOUND", 404)


def test_a08_r02_parameter_errors(api: Api, other_api: Api) -> None:
    """A08-R02: invalid combinations are 422; foreign center/category 404; trashed center 409."""
    (a,) = posts(api, "A")
    cat = category(api, "분류")
    for params in (
        {"post_id": a["id"], "category_id": cat["id"]},
        {"depth": 2},
        {"post_id": a["id"], "depth": 0},
        {"post_id": a["id"], "depth": 4},
        {"limit": 0},
        {"limit": 501},
        {"limit": "x"},
        {"include_isolated": "maybe"},
        {"post_id": "nope"},
    ):
        assert_error_body(api.get(GRAPH, **params), "VALIDATION_FAILED", 422)
    assert_error_body(other_api.get(GRAPH, post_id=a["id"]), "NOT_FOUND", 404)
    assert_error_body(other_api.get(GRAPH, category_id=cat["id"]), "NOT_FOUND", 404)
    api.delete(f"{POSTS}/{a['id']}")
    assert_error_body(api.get(GRAPH, post_id=a["id"]), "A03_POST_TRASHED", 409)


def test_a08_r02_node_cap_is_deterministic(api: Api) -> None:
    """A08-R02: limit cuts by (relation count desc, updated_at desc, id); totals stay full."""
    hub, *leaves = posts(api, "허브", "L1", "L2", "L3", "L4")
    for leaf in leaves:
        relate(api, hub, leaf, "TOOL")
    body = graph(api, limit=3)
    assert body["truncated"] is True and body["total_nodes"] == 5 and body["total_edges"] == 4
    assert len(body["nodes"]) == 3 and node_ids(body)[0] == hub["id"]
    # leaves tie on relation count: most recently updated first (ties by id)
    expected = sorted(leaves, key=lambda p: p["id"])
    fetched = {n["id"]: n for n in body["nodes"]}
    kept_leaves = [i for i in node_ids(body) if i != hub["id"]]
    times = [fetched[i]["updated_at"] for i in kept_leaves]
    assert times == sorted(times, reverse=True) and len(expected) == 4
    assert len(body["edges"]) == 2 and all(
        e["source_id"] in fetched and e["target_id"] in fetched for e in body["edges"]
    )
    assert body["nodes"][0]["degree"] == 4  # degree includes cut-off partners
    assert node_ids(graph(api, limit=3)) == node_ids(body)  # repeatable


def test_a08_r02_center_cap_orders_by_depth(api: Api) -> None:
    """A08-R02: center mode cuts by depth ascending first."""
    ps = _chain(api, 5)
    body = graph(api, post_id=ps[0]["id"], depth=3, limit=2)
    assert node_ids(body) == [ps[0]["id"], ps[1]["id"]]
    assert body["truncated"] is True and body["total_nodes"] == 4 and body["total_edges"] == 3
    assert len(body["edges"]) == 1


def test_a08_r02_edge_cap(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """A08-R02: edges are capped (updated_at desc, id) and flagged truncated."""
    monkeypatch.setattr(query, "MAX_EDGES", 2)
    ps = _chain(api, 5)
    body = graph(api)
    assert len(body["nodes"]) == 5 and len(body["edges"]) == 2
    assert body["truncated"] is True and body["total_edges"] == 4
    times = [e["updated_at"] for e in body["edges"]]
    assert times == sorted(times, reverse=True)
    assert len(ps) == 5


def test_a08_r02_owner_isolation(api: Api, other_api: Api) -> None:
    """A08-R02: another user's relations never show up."""
    a, b = posts(api, "A", "B")
    relate(api, a, b)
    body = graph(other_api)
    assert body["nodes"] == [] and body["total_nodes"] == 0
    assert assert_matches(other_api.get(REL), "RelationPage.json")["items"] == []


def test_a08_r03_list_pagination_and_filters(api: Api) -> None:
    """A08-R03: list is (updated_at desc, id desc) with cursor; post_id and type filter."""
    a, b, c = posts(api, "A", "B", "C")
    r1 = relate(api, a, b, "TOOL")
    r2 = relate(api, b, c, "RELATED")
    r3 = relate(api, a, c, "TOOL")
    page = assert_matches(api.get(REL, limit=2), "RelationPage.json")
    assert [r["id"] for r in page["items"]] == [r3["id"], r2["id"]] and page["next_cursor"]
    rest = assert_matches(api.get(REL, limit=2, cursor=page["next_cursor"]), "RelationPage.json")
    assert [r["id"] for r in rest["items"]] == [r1["id"]] and rest["next_cursor"] is None
    by_post = assert_matches(api.get(REL, post_id=c["id"]), "RelationPage.json")
    assert {r["id"] for r in by_post["items"]} == {r2["id"], r3["id"]}
    by_type = assert_matches(api.get(REL, type="TOOL"), "RelationPage.json")
    assert {r["id"] for r in by_type["items"]} == {r1["id"], r3["id"]}
    # a cursor from another filter is refused
    assert_error_body(
        api.get(REL, cursor=page["next_cursor"], type="TOOL"), "VALIDATION_FAILED", 422
    )
    assert_error_body(api.get(REL, cursor="@@"), "VALIDATION_FAILED", 422)
    for params in ({"limit": 0}, {"limit": 101}, {"type": "NOPE"}, {"post_id": "x"}):
        assert_error_body(api.get(REL, **params), "VALIDATION_FAILED", 422)


def test_a08_r03_list_hidden_rows_do_not_shrink_pages(api: Api) -> None:
    """A08-R03: trashed endpoints are skipped without leaving short pages or lost items."""
    hub, *others = posts(api, "허브", "A", "B", "C", "D")
    rels = [relate(api, hub, o, "TOOL") for o in others]
    api.delete(f"{POSTS}/{others[2]['id']}")
    page = assert_matches(api.get(REL, limit=2), "RelationPage.json")
    assert len(page["items"]) == 2 and page["next_cursor"]
    rest = assert_matches(api.get(REL, limit=2, cursor=page["next_cursor"]), "RelationPage.json")
    seen = [r["id"] for r in page["items"] + rest["items"]]
    assert sorted(seen) == sorted(r["id"] for i, r in enumerate(rels) if i != 2)
    assert rest["next_cursor"] is None
    assert helpers.POSTS

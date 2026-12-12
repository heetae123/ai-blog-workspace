"""A08 test helpers: posts are created through A03's HTTP API, relations through A08's."""

from __future__ import annotations

from typing import Any

from tests.a03.helpers import Api, body_of, create_post
from tests.helpers import assert_matches

REL = "/api/v1/graph/relations"
GRAPH = "/api/v1/graph"
POSTS = "/api/v1/posts"


def posts(api: Api, *titles: str, **extra: Any) -> list[dict[str, Any]]:
    return [create_post(api, t, **extra) for t in titles]


def relate(
    api: Api, source: dict[str, Any], target: dict[str, Any], type_: str = "RELATED", **extra: Any
) -> dict[str, Any]:
    resp = api.post(
        REL, {"source_id": source["id"], "target_id": target["id"], "type": type_, **extra}
    )
    body: dict[str, Any] = assert_matches(resp, "Relation.json", 201)
    return body


def graph(api: Api, **params: Any) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(api.get(GRAPH, **params), "Graph.json")
    return body


def node_ids(body: dict[str, Any]) -> list[str]:
    return [n["id"] for n in body["nodes"]]


def category(api: Api, name: str, parent_id: str | None = None) -> dict[str, Any]:
    resp = api.post("/api/v1/categories", {"name": name, "parent_id": parent_id})
    assert resp.status_code == 201, resp.content
    body: dict[str, Any] = body_of(resp)
    return body

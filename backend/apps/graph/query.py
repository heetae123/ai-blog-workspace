"""GET /graph (MODULE_CONTRACTS 18.3). Scope, caps and cut-off order are deterministic."""

from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from apps.graph import errors, relations
from apps.graph.constants import DEFAULT_NODE_LIMIT, MAX_DEPTH, MAX_EDGES, MAX_NODE_LIMIT, TYPES
from apps.graph.models import Relation
from apps.posts import interfaces as posts_api
from apps.posts.interfaces import PostSummary


@dataclass(frozen=True)
class GraphParams:
    post_id: uuid.UUID | None = None
    depth: int | None = None
    category_id: uuid.UUID | None = None
    types: tuple[str, ...] | None = None
    include_isolated: bool = False
    include_archived: bool = True
    limit: int = DEFAULT_NODE_LIMIT


def parse_types(raw: str | None) -> tuple[str, ...] | None:
    if raw is None:
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    bad = [p for p in parts if p not in TYPES]
    if bad or not parts:
        raise errors.invalid_types(bad or [raw])
    return tuple(dict.fromkeys(parts))


def _validate(params: GraphParams) -> None:
    if params.post_id is not None and params.category_id is not None:
        raise errors.invalid("category_id", "post_id와 category_id는 함께 쓸 수 없습니다.")
    if params.depth is not None:
        if params.post_id is None:
            raise errors.invalid("depth", "depth는 post_id와 함께 써야 합니다.")
        if not 1 <= params.depth <= MAX_DEPTH:
            raise errors.invalid("depth", "depth는 1~3이어야 합니다.")
    if not 1 <= params.limit <= MAX_NODE_LIMIT:
        raise errors.invalid("limit", "limit은 1~500이어야 합니다.")


def _recency(post: PostSummary) -> tuple[float, str]:
    return (-post.updated_at.timestamp(), str(post.id))


def _edge_rank(row: Any) -> tuple[float, str]:
    return (-row.updated_at.timestamp(), str(row.id))


def _bfs(
    center: uuid.UUID, depth: int, adjacency: dict[uuid.UUID, set[uuid.UUID]]
) -> dict[uuid.UUID, int]:
    seen = {center: 0}
    frontier = [center]
    for level in range(1, depth + 1):
        nxt: list[uuid.UUID] = []
        for node in frontier:
            for other in adjacency.get(node, ()):
                if other not in seen:
                    seen[other] = level
                    nxt.append(other)
        frontier = nxt
    return seen


def _node(post: PostSummary, degree: int, depth: int | None) -> dict[str, Any]:
    return {
        "id": str(post.id),
        "title": post.title,
        "slug": post.slug,
        "category_id": str(post.category_id) if post.category_id else None,
        "editing_state": post.editing_state,
        "archived": post.archived,
        "published_current": post.published_revision is not None
        and post.published_revision == post.revision,
        "degree": degree,
        "depth": depth,
        "updated_at": post.updated_at.isoformat(),
    }


def build_graph(owner_id: uuid.UUID, params: GraphParams) -> dict[str, Any]:
    _validate(params)
    center: PostSummary | None = None
    scope_ids: set[uuid.UUID] | None = None  # category ids
    if params.post_id is not None:
        center = posts_api.authorized_post(owner_id, params.post_id, allow_trashed=False)
    elif params.category_id is not None:
        scope_ids = set(posts_api.category_scope(owner_id, params.category_id))

    posts = relations.visible_posts(owner_id)  # trashed posts are not in it
    if not params.include_archived:
        posts = {i: p for i, p in posts.items() if not p.archived or (center and i == center.id)}
    queryset = Relation.objects.filter(owner_id=owner_id)
    if params.types is not None:
        queryset = queryset.filter(type__in=params.types)
    visible = [r for r in queryset if r.source_id in posts and r.target_id in posts]

    degree: dict[uuid.UUID, int] = defaultdict(int)
    adjacency: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for r in visible:
        degree[r.source_id] += 1
        degree[r.target_id] += 1
        adjacency[r.source_id].add(r.target_id)
        adjacency[r.target_id].add(r.source_id)

    depths: dict[uuid.UUID, int] | None = None
    if center is not None:
        depth = params.depth or 1
        depths = _bfs(center.id, depth, adjacency)
        members = set(depths)
        order: list[uuid.UUID] = sorted(
            members,
            key=lambda i: (depths[i], *_recency(posts[i])),
        )
        scope_edges = [r for r in visible if r.source_id in members and r.target_id in members]
    else:
        if scope_ids is not None:
            members = {i for i, p in posts.items() if p.category_id in scope_ids}
        else:
            members = set(posts)
        scope_edges = [r for r in visible if r.source_id in members and r.target_id in members]
        inner: dict[uuid.UUID, int] = defaultdict(int)
        for r in scope_edges:
            inner[r.source_id] += 1
            inner[r.target_id] += 1
        if not params.include_isolated:
            members = {i for i in members if inner[i] > 0}
        order = sorted(members, key=lambda i: (-inner[i], *_recency(posts[i])))

    total_nodes, total_edges = len(order), len(scope_edges)
    kept = order[: params.limit]
    kept_set = set(kept)
    edges = sorted(
        (r for r in scope_edges if r.source_id in kept_set and r.target_id in kept_set),
        key=_edge_rank,
    )[:MAX_EDGES]
    titles = {i: p.title for i, p in posts.items() if i in kept_set}
    return {
        "nodes": [
            _node(posts[i], degree[i], depths[i] if depths is not None else None) for i in kept
        ],
        "edges": [relations.to_dict(r, titles) for r in edges],
        "truncated": len(kept) < total_nodes or len(edges) < total_edges,
        "total_nodes": total_nodes,
        "total_edges": total_edges,
        "center_id": str(center.id) if center else None,
        "depth": (params.depth or 1) if center else None,
    }

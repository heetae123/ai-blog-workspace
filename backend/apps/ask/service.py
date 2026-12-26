"""Questions about the posts of one person (MODULE_CONTRACTS 22).

The posts go to the RAG service when something is asked, not when they are saved: every request
says which posts there are now and in which version, and the service names those that it has to be
sent first. So saving never waits for it, and it can never answer from an old text."""

from __future__ import annotations

import uuid
from typing import Any

from apps.ask import client, errors
from apps.posts import interfaces as posts

# How often the posts may turn out to have changed again while they were being sent.
ROUNDS = 3
POSTS_AT_ONCE = 20
SCENES = ("learning", "settings")


def ready(owner_id: uuid.UUID) -> dict[str, Any]:
    return _about_posts(owner_id, "ready", {})["ready"]


def ask(owner_id: uuid.UUID, question: str, instead_of: uuid.UUID | None) -> dict[str, Any]:
    body: dict[str, Any] = {"question": question}
    if instead_of is not None:
        body["instead_of"] = str(instead_of)
    return _about_posts(owner_id, "ask", body)["answer"]


def answer(owner_id: uuid.UUID, answer_id: uuid.UUID) -> dict[str, Any]:
    found = client.call("GET", f"/v1/{owner_id}/answers/{answer_id}")
    if found is None:
        raise errors.answer_gone()
    return found["answer"]


def scene(owner_id: uuid.UUID, question: str | None) -> dict[str, Any]:
    body = {} if question is None else {"question": question}
    return _about_posts(owner_id, "scene", body)["scene"]


def fixed_scene(name: str) -> dict[str, Any]:
    if name not in SCENES:
        raise errors.not_found()
    return _found(client.call("GET", f"/v1/scenes/{name}"))


def _about_posts(owner_id: uuid.UUID, what: str, body: dict[str, Any]) -> dict[str, Any]:
    for last in range(ROUNDS + 1):
        listing = [[str(id), version] for id, version in posts.post_versions(owner_id)]
        reply = _found(client.call("POST", f"/v1/{owner_id}/{what}", {"posts": listing, **body}))
        if not reply["missing"]:
            return reply
        if last < ROUNDS:
            _send(owner_id, [uuid.UUID(id) for id in reply["missing"]])
    raise errors.unavailable()


def _send(owner_id: uuid.UUID, post_ids: list[uuid.UUID]) -> None:
    for start in range(0, len(post_ids), POSTS_AT_ONCE):
        texts = posts.read_post_texts(owner_id, post_ids[start : start + POSTS_AT_ONCE])
        bodies = [
            {"id": str(t.post_id), "version": t.version, "title": t.title, "blocks": t.blocks}
            for t in texts
        ]
        _found(client.call("POST", f"/v1/{owner_id}/posts", {"posts": bodies}))


def _found(reply: dict[str, Any] | None) -> dict[str, Any]:
    if reply is None:
        raise errors.unavailable()
    return reply

"""Questions about the posts of one person (MODULE_CONTRACTS 22).

The posts go to the RAG service when something is asked, not when they are saved: every request
says which posts there are now and in which version, and the service names those that it has to be
sent first. So saving never waits for it, and it can never answer from an old text.

The service writes the answer and holds it for a while. It is stored (conversations.py) when
somebody reads it for the first time after it is finished: the browser does so while it waits.

Which RAG answers, and whether the posts are looked at, is what is set (rags.py) when the question
is taken. A request cannot say so."""

from __future__ import annotations

import uuid
from time import monotonic
from typing import Any

from apps.ask import client, conversations, errors, rags
from apps.posts import interfaces as posts

# How often the posts may turn out to have changed again while they were being sent.
ROUNDS = 3
POSTS_AT_ONCE = 20


def ready(owner_id: uuid.UUID) -> dict[str, Any]:
    use = rags.in_use(owner_id)
    if use.with_posts:
        found: dict[str, Any] = _about_posts(owner_id, "ready", _recipe(use))["ready"]
        return found
    # Only the AI is woken: not even the list of the posts is sent.
    n = len(posts.post_versions(owner_id))
    return {"posts": n, **_found(client.call("POST", "/v1/wake", {}, until=client.begin()))}


def ask(
    owner_id: uuid.UUID,
    question: str,
    instead_of: uuid.UUID | None = None,
    conversation_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    use = rags.in_use(owner_id)
    body: dict[str, Any] = {"question": question, **_recipe(use)}
    if instead_of is not None:
        body["instead_of"] = str(instead_of)
    conversation = None
    if conversation_id is not None:
        conversation = conversations.owned(owner_id, conversation_id)
        body["before"] = conversations.said_before(
            conversation, question, instead_of, with_posts=use.with_posts
        )
    if use.with_posts:
        answer: dict[str, Any] = _about_posts(owner_id, "ask", body)["answer"]
    else:  # not even the list of the posts is sent
        until = client.begin()
        answer = _found(client.call("POST", f"/v1/{owner_id}/chat", body, until=until))["answer"]
    turn = conversations.add(owner_id, conversation, answer, instead_of, use)
    return conversations.shown(turn, answer)


def answer(owner_id: uuid.UUID, answer_id: uuid.UUID) -> dict[str, Any]:
    turn = conversations.owned_turn(owner_id, answer_id)
    if turn is None or turn.forgotten:
        raise errors.answer_gone()
    if turn.answer is not None:
        return conversations.shown(turn, turn.answer)
    until = monotonic() + client.LOOK_SECONDS
    found = client.call("GET", f"/v1/{owner_id}/answers/{answer_id}", until=until, at_once=True)
    if found is None:
        raise errors.answer_gone()
    turn = conversations.keep(owner_id, turn, found["answer"])
    if turn.forgotten:
        raise errors.answer_gone()
    return conversations.shown(turn, turn.answer or found["answer"])


def _recipe(use: rags.InUse) -> dict[str, Any]:
    """Nothing for the basic RAG: then the service does what it always did."""
    return {} if use.rag is None else {"recipe": use.rag["recipe"]}


def lab_try(
    owner_id: uuid.UUID, recipe: dict[str, Any], question: str | None, meaning: bool
) -> dict[str, Any]:
    """What other settings would find in the posts. No question is answered with them."""
    body: dict[str, Any] = {"recipe": recipe, "meaning": meaning}
    if question is not None:
        body["question"] = question
    return _about_posts(owner_id, "lab/try", body)["try"]


def lab_answer(owner_id: uuid.UUID, question: str, recipe: dict[str, Any]) -> dict[str, Any]:
    """To compare settings, also those of a RAG that is not approved. It is stored nowhere."""
    return _about_posts(owner_id, "lab/answer", {"question": question, "recipe": recipe})["answer"]


def lab_answer_again(owner_id: uuid.UUID, answer_id: uuid.UUID) -> dict[str, Any]:
    until = monotonic() + client.LOOK_SECONDS
    path = f"/v1/{owner_id}/lab/answers/{answer_id}"
    found = client.call("GET", path, until=until, at_once=True)
    if found is None:
        raise errors.answer_gone()
    return found["answer"]


def lab_exam(recipes: list[dict[str, Any]]) -> dict[str, Any]:
    reply = client.call("POST", "/v1/lab/exam", {"recipes": recipes}, until=client.begin())
    return _found(reply)["exam"]


def _about_posts(owner_id: uuid.UUID, what: str, body: dict[str, Any]) -> dict[str, Any]:
    until = client.begin()
    for last in range(ROUNDS + 1):
        listing = [[str(id), version] for id, version in posts.post_versions(owner_id)]
        question = {"posts": listing, **body}
        reply = _found(client.call("POST", f"/v1/{owner_id}/{what}", question, until=until))
        if reply.get("too_many"):
            raise errors.rag_too_fine()
        if not reply["missing"]:
            return reply
        if last < ROUNDS:
            _send(owner_id, [uuid.UUID(id) for id in reply["missing"]], until)
    raise errors.unavailable()


def _send(owner_id: uuid.UUID, post_ids: list[uuid.UUID], until: float) -> None:
    """When there is no time for all of them, the next request goes on with the rest."""
    for start in range(0, len(post_ids), POSTS_AT_ONCE):
        texts = posts.read_post_texts(owner_id, post_ids[start : start + POSTS_AT_ONCE])
        bodies = [
            {"id": str(t.post_id), "version": t.version, "title": t.title, "blocks": t.blocks}
            for t in texts
        ]
        _found(client.call("POST", f"/v1/{owner_id}/posts", {"posts": bodies}, until=until))


def _found(reply: dict[str, Any] | None) -> dict[str, Any]:
    if reply is None:
        raise errors.unavailable()
    return reply

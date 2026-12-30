"""The conversations that are kept (MODULE_CONTRACTS 22.10). Every query filters by the owner."""

from __future__ import annotations

import base64
import json
import re
import uuid
from datetime import datetime
from typing import Any

from django.db import connection, transaction
from django.db.models import Q, QuerySet
from django.utils import timezone

from apps.ask import errors, rags
from apps.ask.models import Conversation, Turn
from apps.posts import interfaces as posts

TURNS_AT_ONCE = 30
# So many questions back the AI is told what was talked about.
REMEMBERED = 3
_LONGEST_REMEMBERED = 1000  # letters of one answer
_MARK = re.compile(r"(?<!\\)\[\d+\]")
_LOCK = 1301  # advisory lock: storing an answer and deleting a post for good, one after the other


# --- reading ----------------------------------------------------------------------------------


def owned(owner_id: uuid.UUID, id: uuid.UUID) -> Conversation:
    found = Conversation.objects.filter(owner_id=owner_id, id=id).first()
    if found is None:
        raise errors.not_found()
    return found


def owned_turn(owner_id: uuid.UUID, id: uuid.UUID) -> Turn | None:
    return Turn.objects.filter(conversation__owner_id=owner_id, id=id).first()


def page(owner_id: uuid.UUID, limit: int, cursor: str | None) -> dict[str, Any]:
    """The one that was used last comes first."""
    rows: QuerySet[Conversation] = Conversation.objects.filter(owner_id=owner_id)
    if cursor:
        when, last = _decode(cursor)
        rows = rows.filter(Q(updated_at__lt=when) | Q(updated_at=when, id__lt=last))
    found = list(rows.order_by("-updated_at", "-id")[: limit + 1])
    shown = found[:limit]
    more = _encode(shown[-1]) if len(found) > limit else None
    return {"items": [_summary(one) for one in shown], "next_cursor": more}


def view(owner_id: uuid.UUID, id: uuid.UUID, before: uuid.UUID | None) -> dict[str, Any]:
    """The last turns of it, or the last ones before the turn ``before``; the oldest first."""
    conversation = owned(owner_id, id)
    turns = Turn.objects.filter(conversation=conversation)
    if before is not None:
        first = turns.filter(id=before).first()
        if first is None:
            raise errors.not_found()
        turns = _before(turns, first)
    found = list(turns.order_by("-asked_at", "-id")[: TURNS_AT_ONCE + 1])
    return {
        **_summary(conversation),
        "turns": [_turn(one) for one in reversed(found[:TURNS_AT_ONCE])],
        "has_earlier": len(found) > TURNS_AT_ONCE,
    }


def said_before(
    conversation: Conversation, question: str, instead_of: uuid.UUID | None, *, with_posts: bool
) -> list[dict[str, str | None]]:
    """What the AI is told of the talk so far, the oldest first. For a question that is asked once
    more (see ``add``) that is what had been said when it was asked for the first time. Without
    the posts it is told no answer that was written from one."""
    turns = Turn.objects.filter(conversation=conversation)
    again = _again(conversation, question, instead_of)
    if again is not None:
        turns = _before(turns, again)
    last = reversed(turns.order_by("-asked_at", "-id")[:REMEMBERED])
    return [
        _said(turn) if with_posts or not turn.with_posts else _only_asked(turn) for turn in last
    ]


def _before(turns: QuerySet[Turn], one: Turn) -> QuerySet[Turn]:
    return turns.filter(Q(asked_at__lt=one.asked_at) | Q(asked_at=one.asked_at, id__lt=one.id))


def _again(conversation: Conversation, question: str, instead_of: uuid.UUID | None) -> Turn | None:
    """The turn that the new one takes the place of: the same question of the same talk."""
    if instead_of is None:
        return None
    turns = Turn.objects.filter(conversation=conversation)
    return turns.filter(id=instead_of, question=question).first()


def _only_asked(turn: Turn) -> dict[str, str | None]:
    return {"question": turn.question, "answer": None}


def _said(turn: Turn) -> dict[str, str | None]:
    answer = turn.answer
    # Still being written, lost or forgotten, or the AI was away: the question helps all the same.
    if answer is None or (answer["result"] == "WITHOUT_POSTS" and not answer["text"]):
        return _only_asked(turn)
    text = answer["text"]
    if answer["result"] in (
        "ANSWERED",
        "WITHOUT_POSTS",
    ):  # the numbers of its sources mean nothing any more
        text = _MARK.sub("", text).replace("\\[", "[")
    said = {"question": turn.question, "answer": text[:_LONGEST_REMEMBERED]}
    if answer["understood_as"]:
        said.update(question=answer["understood_as"], typed=turn.question)
    return said


def _summary(conversation: Conversation) -> dict[str, Any]:
    return {
        "id": str(conversation.id),
        "title": conversation.title,
        "updated_at": conversation.updated_at.isoformat(),
    }


def _turn(turn: Turn) -> dict[str, Any]:
    return {
        "id": str(turn.id),
        "question": turn.question,
        "asked_at": turn.asked_at.isoformat(),
        "answer": None if turn.answer is None else shown(turn, turn.answer),
        "forgotten": turn.forgotten,
        "rag": rags.shown(turn.with_posts, turn.rag),
    }


def shown(turn: Turn, answer: dict[str, Any]) -> dict[str, Any]:
    return {
        "looked_at": None,  # an answer from before this was told
        **answer,
        "conversation_id": str(turn.conversation_id),
        "rag": rags.shown(turn.with_posts, turn.rag),
    }


# --- changes ----------------------------------------------------------------------------------


def add(
    owner_id: uuid.UUID,
    conversation: Conversation | None,
    answer: dict[str, Any],
    instead_of: uuid.UUID | None,
    use: rags.InUse,
) -> Turn:
    """The question has been taken. A new conversation begins with it if there is none yet. When
    the same question has been asked once more, the new answer takes the place of the old one."""
    question = answer["question"]
    now = timezone.now()
    with transaction.atomic():
        if conversation is None:
            conversation = Conversation.objects.create(
                owner_id=owner_id, title=question, created_at=now, updated_at=now
            )
        elif not Conversation.objects.filter(id=conversation.id).update(updated_at=now):
            raise errors.not_found()  # deleted in the meantime
        asked_at = now
        again = _again(conversation, question, instead_of)
        if again is not None:
            asked_at = again.asked_at
            again.delete()
        turn = Turn.objects.create(
            id=answer["id"],
            conversation=conversation,
            question=question,
            asked_at=asked_at,
            with_posts=use.with_posts,
            rag=use.rag,
        )
    return keep(owner_id, turn, answer)


def keep(owner_id: uuid.UUID, turn: Turn, answer: dict[str, Any]) -> Turn:
    """Store the answer once it does not change any more."""
    if answer["state"] != "DONE":
        return turn
    with transaction.atomic():
        _one_after_the_other(owner_id)
        fresh = Turn.objects.select_for_update().filter(id=turn.id).first()
        if fresh is None or fresh.answer is not None or fresh.forgotten:
            return fresh or turn
        fresh.answer = answer
        # A post may have been deleted for good since it was asked, and nobody will say so again.
        wanted = {uuid.UUID(source["post_id"]) for source in answer["sources"]}
        there = posts.list_post_summaries(owner_id, post_ids=[*wanted], include_trashed=True)
        for gone in wanted - {uuid.UUID(str(post.id)) for post in there}:
            _forget(fresh, str(gone))
        fresh.save(update_fields=["answer", "forgotten"])
    return fresh


def delete(owner_id: uuid.UUID, id: uuid.UUID) -> None:
    with transaction.atomic():
        _one_after_the_other(owner_id)  # both this and forget_post lock many turns
        # Whoever is adding a question to it (add) is waited for: that one is deleted, too.
        found = Conversation.objects.select_for_update().filter(owner_id=owner_id, id=id).first()
        if found is None:
            raise errors.not_found()
        found.delete()


def forget_post(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """The post is deleted for good: so is what was quoted from it, and every answer that was
    written from it. The question stays, and so do answers that only had it beside others. How the
    questions after it were understood may have words of that answer in it, so this goes, too, and
    an answer that is still being written for one of them is not stored."""
    gone = str(post_id)
    with transaction.atomic():
        _one_after_the_other(owner_id)
        turns = Turn.objects.select_for_update(of=("self",))
        rows = list(
            turns.filter(
                conversation__owner_id=owner_id, answer__sources__contains=[{"post_id": gone}]
            )
        )
        for turn in rows:
            _forget(turn, gone)
            turn.save(update_fields=["answer", "forgotten"])
        for turn in rows:
            if not turn.forgotten:
                continue
            # Without the posts nothing of that answer was told.
            later = turns.filter(
                conversation_id=turn.conversation_id, forgotten=False, with_posts=True
            )
            for one in later.filter(asked_at__gte=turn.asked_at):
                if one.answer is None:
                    one.forgotten = True
                else:
                    one.answer = {**one.answer, "understood_as": None}
                one.save(update_fields=["answer", "forgotten"])
    return len(rows)


def _one_after_the_other(owner_id: uuid.UUID) -> None:
    """Until the end of the transaction. Otherwise an answer could be stored while its post is
    being deleted, and neither side would see the other."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", [_LOCK, str(owner_id)])


def _forget(turn: Turn, post_id: str) -> None:
    if turn.answer is None:
        return
    sources = turn.answer["sources"]
    # When the AI has not said where it is from, it may be from any of them.
    named = [source for source in sources if source["cited"]] or sources
    if turn.answer["text"] and any(source["post_id"] == post_id for source in named):
        turn.answer, turn.forgotten = None, True
        return
    left = [source for source in sources if source["post_id"] != post_id]
    turn.answer = {**turn.answer, "sources": left}


# --- cursor -----------------------------------------------------------------------------------


def _encode(last: Conversation) -> str:
    raw = json.dumps([last.updated_at.isoformat(), str(last.id)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        when, id = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        moment = datetime.fromisoformat(when)
        if moment.tzinfo is None:
            raise ValueError("no time zone")
        return moment, uuid.UUID(id)
    except (ValueError, TypeError, AttributeError) as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc

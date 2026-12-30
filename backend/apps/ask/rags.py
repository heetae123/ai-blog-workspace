"""The RAGs that somebody has made in the lab, and which one answers (MODULE_CONTRACTS 22.12).

Three things are kept here whatever a page sends: only an approved RAG answers, only the owner
gets at it, and its settings never change once it is kept. Every query filters by the owner."""

from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import dataclass
from typing import Any

from django.db import connection, transaction
from django.utils import timezone

from apps.ask import errors
from apps.ask.models import AskSetting, RagProfile

BASIC_NAME = "기본 RAG"
# What the RAG service does when no settings are sent (aibw_rag.workspace.lab.START).
BASIC: dict[str, Any] = {
    "cut": {"where": "sentence", "longest": 400, "overlap": 1},
    "words": {"repeat": 1.2, "length": 0.75},
    "meaning": {"share": 0, "numbers": 24},
    "pick": {"candidates": 20, "variety": 0, "pieces": 5},
    "answer": {"freedom": 0, "reads": 8192},
}
MOST = 10  # with the basic one all of them fit into one exam (LabExamRequest)
_VARIANT = re.compile("[\ufe00-\ufe0f\U000e0100-\U000e01ef]")  # which picture of a sign is meant
_LOCK = 1302  # advisory lock: one change after the other


@dataclass(frozen=True)
class InUse:
    """How a question is answered now. ``rag``: AskRag.json, or None for the basic one."""

    with_posts: bool
    rag: dict[str, Any] | None


def in_use(owner_id: uuid.UUID) -> InUse:
    setting = AskSetting.objects.filter(owner_id=owner_id).select_related("chosen").first()
    if setting is None:
        return InUse(True, None)
    chosen = setting.chosen
    if not setting.with_posts or chosen is None or chosen.approved_at is None:
        return InUse(setting.with_posts, None)
    return InUse(True, {"id": str(chosen.id), "name": chosen.name, "recipe": chosen.recipe})


def shown(with_posts: bool, rag: dict[str, Any] | None) -> dict[str, Any] | None:
    """What an answer says about it (AskRag.json)."""
    if not with_posts:
        return None
    return rag or {"id": None, "name": BASIC_NAME, "recipe": BASIC}


def view(owner_id: uuid.UUID) -> dict[str, Any]:
    setting = AskSetting.objects.filter(owner_id=owner_id).first()
    rows = RagProfile.objects.filter(owner_id=owner_id).order_by("-created_at", "-id")
    return {
        "with_posts": setting is None or setting.with_posts,
        "chosen": str(setting.chosen_id) if setting and setting.chosen_id else None,
        "items": [_profile(one) for one in rows],
        "basic": BASIC,
        "most": MOST,
    }


def _profile(one: RagProfile) -> dict[str, Any]:
    return {
        "id": str(one.id),
        "name": one.name,
        "recipe": one.recipe,
        "created_at": one.created_at.isoformat(),
        "approved_at": one.approved_at and one.approved_at.isoformat(),
    }


@transaction.atomic
def add(owner_id: uuid.UUID, name: str, recipe: dict[str, Any], turn_on: bool) -> dict[str, Any]:
    _one_after_the_other(owner_id)
    if RagProfile.objects.filter(owner_id=owner_id).count() >= MOST:
        raise errors.too_many_rags(MOST)
    _is_free(owner_id, name)
    new = RagProfile.objects.create(owner_id=owner_id, name=name, recipe=recipe)
    if turn_on:
        _turn_on(new)
    return view(owner_id)


@transaction.atomic
def change(owner_id: uuid.UUID, id: uuid.UUID, name: str | None, turn_on: bool) -> dict[str, Any]:
    _one_after_the_other(owner_id)
    found = _owned(owner_id, id)
    if name is not None and name != found.name:
        _is_free(owner_id, name, own=id)
        found.name = name
        found.save(update_fields=["name"])
    if turn_on:
        _turn_on(found)
    return view(owner_id)


@transaction.atomic
def delete(owner_id: uuid.UUID, id: uuid.UUID) -> None:
    """The setting that had chosen it goes back to the basic RAG (SET_NULL)."""
    _one_after_the_other(owner_id)
    _owned(owner_id, id).delete()


@transaction.atomic
def choose(owner_id: uuid.UUID, with_posts: bool, chosen: uuid.UUID | None) -> dict[str, Any]:
    _one_after_the_other(owner_id)
    if chosen is not None and _owned(owner_id, chosen).approved_at is None:
        raise errors.rag_not_approved()
    _set(owner_id, with_posts, chosen)
    return view(owner_id)


def _turn_on(one: RagProfile) -> None:
    if one.approved_at is None:
        one.approved_at = timezone.now()
        one.save(update_fields=["approved_at"])
    _set(one.owner_id, True, one.id)


def _set(owner_id: uuid.UUID, with_posts: bool, chosen: uuid.UUID | None) -> None:
    AskSetting.objects.update_or_create(
        owner_id=owner_id, defaults={"with_posts": with_posts, "chosen_id": chosen}
    )


def _owned(owner_id: uuid.UUID, id: uuid.UUID) -> RagProfile:
    found = RagProfile.objects.filter(owner_id=owner_id, id=id).first()
    if found is None:
        raise errors.not_found()
    return found


def _is_free(owner_id: uuid.UUID, name: str, own: uuid.UUID | None = None) -> None:
    look = _look(name)
    if "".join(look.split()).casefold() == "".join(BASIC_NAME.split()).casefold():
        raise errors.invalid("name", "‘기본 RAG’는 쓸 수 없는 이름입니다.")
    others = RagProfile.objects.filter(owner_id=owner_id).values_list("id", "name")
    if look in {_look(other) for id, other in others if id != own}:
        raise errors.invalid("name", "같은 이름의 RAG가 이미 있습니다.")


def _look(name: str) -> str:
    """The same for two names that nobody can tell apart in a list."""
    return unicodedata.normalize("NFKC", _VARIANT.sub("", name))


def _one_after_the_other(owner_id: uuid.UUID) -> None:
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", [_LOCK, str(owner_id)])

"""The same questions under several settings, for the "설정을 바꾸면" screen.

Every setting really cuts and indexes the example texts and takes the same exam: questions whose
right sentence is known (``examples/eval/qa-easy.jsonl``; three have two). A question counts as
found when the piece ranked first contains a right sentence.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from ..core.models import EvalItem
from ..pipeline import QuerySession

#: Size name -> longest piece in characters. "whole" is longer than any text: one piece each.
SIZES: dict[str, int] = {"small": 100, "medium": 400, "whole": 10_000_000}
#: (size, method) pairs, one thing changed at a time.
SETTINGS: tuple[tuple[str, str], ...] = (
    ("small", "keyword"),
    ("medium", "keyword"),
    ("whole", "keyword"),
    ("medium", "meaning"),
    ("medium", "both"),
)


def exam(session: QuerySession, items: Sequence[EvalItem]) -> dict[str, Any]:
    """The exam of one setting, question by question."""
    position = {chunk_id: i for i, chunk_id in enumerate(session.chunks)}
    results = []
    read = 0
    for item in items:
        hits = session.ask(item.query, log=False)["reranked"]
        # Any one of the right sentences is enough.
        ranks = [
            int(hit["rank"])
            for hit in hits
            for e in item.evidence
            if hit["source_path"] == e.source_path and e.quote in hit["text"]
        ]
        read += len(hits[0]["text"]) if hits else 0
        results.append(
            {
                "rank": min(ranks, default=None),
                "first": position[hits[0]["chunk_id"]] if hits else None,
            }
        )
    return {
        "right": sum(r["rank"] == 1 for r in results),
        "in_five": sum(r["rank"] is not None for r in results),
        "read": round(read / len(items)),  # letters of the first piece, mean of all questions
        "results": results,
    }


def settings_view(
    sessions: Mapping[tuple[str, str], QuerySession], items: Sequence[EvalItem]
) -> dict[str, Any]:
    names: dict[str, int] = {}
    pieces: dict[str, list[dict[str, Any]]] = {}
    for (size, _), session in sessions.items():
        if size not in pieces:
            pieces[size] = [
                {"text": names.setdefault(c.source_path, len(names)), "body": c.text}
                for c in session.chunks.values()
            ]
    return {
        "texts": list(names),
        "pieces": pieces,
        "sizes": {size: SIZES[size] for size in pieces},
        "questions": [
            {"text": item.query, "quotes": [e.quote for e in item.evidence], "answer": item.answer}
            for item in items
        ],
        "settings": [
            {"size": size, "method": method, **exam(session, items)}
            for (size, method), session in sessions.items()
        ],
    }

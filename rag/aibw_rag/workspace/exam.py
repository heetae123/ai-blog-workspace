"""An exam for the model that writes the answers: ``python -m aibw_rag.workspace.exam``.

It asks 60 questions about the example texts of the lab, in the way the workspace does, and counts
the right answers and how often the model admits that the texts do not have one. To be taken
before another model or another wording of the instructions is used. The marking is rough (it
compares pairs of letters), so everything that was not marked as right is printed to be read.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Iterator
from pathlib import Path
from time import sleep
from typing import Any

from ..adapters.ollama import DEFAULT_BASE_URL, OllamaClient
from ..core.models import Document, EvalItem, load_eval_items
from ..stages import parse
from .answers import MODELS, Writer, _plain
from .library import make_session

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
# Easy ones, hard ones (in other words than the texts, and 12 without an answer), 10 without one.
SETS = ("easy", "second", "easy-none")


def example_documents() -> Iterator[Document]:
    for path in sorted([*(EXAMPLES / "easy").glob("*.txt"), *(EXAMPLES / "corpus").glob("*.md")]):
        raw = path.read_text(encoding="utf-8")
        if path.suffix == ".md":
            text, sections, title = parse.parse_markdown(raw, parse.normalize_config({}))
        else:
            text, sections, title = parse.parse_text(raw)
        yield Document(path.name, path.name, "text", title or path.stem, text, sections, "")


def _pairs(text: str) -> set[str]:
    run = _plain(text)
    return {run[i : i + 2] for i in range(len(run) - 1)}


def is_right(item: EvalItem, view: dict[str, Any]) -> bool:
    if not item.answerable:
        return bool(view["result"] == "NOT_IN_POSTS")
    said = _pairs(view["text"])
    wanted = [(item.answer or "", 0.6), *((e.quote, 0.45) for e in item.evidence)]
    return view["result"] == "ANSWERED" and any(
        len(_pairs(text) & said) >= share * max(len(_pairs(text)), 1) for text, share in wanted
    )


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m aibw_rag.workspace.exam", description=__doc__)
    parser.add_argument("--model", default=MODELS[0])
    parser.add_argument("--url", default=DEFAULT_BASE_URL)
    parser.add_argument("--sets", default=",".join(SETS))
    parser.add_argument("--out", type=Path, help="write every answer to this file")
    given = parser.parse_args()
    documents = list(example_documents())
    session, titles = make_session(documents), {d.doc_id: d.title for d in documents}
    writer = Writer(OllamaClient(given.url, timeout_s=5.0), [given.model])
    counts = {True: [0, 0], False: [0, 0]}  # answerable -> right, all
    seconds, views = [], []
    for name in given.sets.split(","):
        for item in load_eval_items(EXAMPLES / "eval" / f"qa-{name}.jsonl"):
            answer = writer.ask(session, titles, item.query)
            while (view := answer.view())["state"] != "DONE":
                sleep(0.02)
            if view["trouble"]:
                raise SystemExit(f"the model does not answer: {view['trouble']}")
            right = is_right(item, view)
            counts[item.answerable][0] += right
            counts[item.answerable][1] += 1
            seconds.append(view["seconds"])
            views.append({"exam": item.id, "right": right, **view})
            if not right or view["unsupported_numbers"]:
                print(f"? {item.id} {item.query}\n  {view['result']}: {view['text'] or '-'}")
                print(f"  wanted: {item.answer or 'no answer'} {view['unsupported_numbers'] or ''}")
    (answered, asked), (admitted, unknown) = counts[True], counts[False]
    print(f"{given.model}: {answered} of {asked} answered, {admitted} of {unknown} admitted")
    print(f"seconds: {sum(seconds) / len(seconds):.1f} on average, {max(seconds)} at most")
    if given.out:
        lines = (json.dumps(view, ensure_ascii=False) + "\n" for view in views)
        given.out.write_text("".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()

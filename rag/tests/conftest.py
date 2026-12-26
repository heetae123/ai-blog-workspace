"""A tiny Korean corpus, evaluation set and experiment file for whole-pipeline tests."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

from aibw_rag import studio

LOCAL = "http://localhost"  # the API answers only under the names of this machine

CORPUS = {
    "bm25.md": (
        "# BM25\n\n## 길이 정규화\n\n"
        "BM25는 문서 길이를 평균 길이로 나누어 긴 문서의 점수를 낮춘다. "
        "매개변수 b가 이 정규화의 세기를 정한다.\n\n"
        "## 포화\n\n"
        "매개변수 k1은 같은 낱말이 여러 번 나올 때 점수가 늘어나는 속도를 늦춘다.\n"
    ),
    "chunking.md": (
        "# 청킹\n\n## 겹침\n\n"
        "이웃한 청크가 일부 문장을 함께 가지도록 겹침을 두면 경계에서 잘린 문맥을 살릴 수 있다.\n\n"
        "## 크기\n\n"
        "청크가 너무 크면 여러 주제가 섞여 점수가 흐려진다.\n"
    ),
    "evaluation.md": (
        "# 평가\n\n## 재현율\n\n"
        "재현율은 찾아야 할 근거 가운데 실제로 찾은 비율이다.\n\n"
        "## 역순위\n\n"
        "평균 역순위는 첫 정답이 나온 순위의 역수를 평균한 값이다.\n"
    ),
}

QA = [
    {
        "id": "q1",
        "query": "BM25에서 문서 길이 정규화의 세기를 정하는 매개변수는?",
        "evidence": [
            {"source_path": "bm25.md", "quote": "매개변수 b가 이 정규화의 세기를 정한다."}
        ],
        "answer": "매개변수 b가 정한다.",
    },
    {
        "id": "q2",
        "query": "청크 경계에서 잘린 문맥을 살리는 방법은?",
        "evidence": [
            {
                "source_path": "chunking.md",
                "quote": "겹침을 두면 경계에서 잘린 문맥을 살릴 수 있다.",
            }
        ],
    },
    {
        "id": "q3",
        "query": "재현율이란 무엇인가?",
        "evidence": [
            {
                "source_path": "evaluation.md",
                "quote": "재현율은 찾아야 할 근거 가운데 실제로 찾은 비율이다.",
            }
        ],
        "answer": "찾아야 할 근거 가운데 실제로 찾은 비율이다.",
    },
    {
        "id": "q4",
        "query": "GPU 메모리는 몇 기가바이트 필요한가?",
        "evidence": [],
        "answerable": False,
    },
]

EXPERIMENT = """
name = "{name}"
description = "tiny test experiment"

[corpus]
dir = "corpus"
include = ["**/*.md"]

[eval]
path = "qa.jsonl"

[chunk]
strategy = "heading"
max_chars = 200
min_chars = 20

[[retriever]]
name = "bm25"
[retriever.embed]
kind = "bm25"

[retrieve]
top_k = 5
candidate_k = 10

[rerank]
kind = "none"
top_n = 3

[generate]
kind = "extractive"

[evaluate]
ks = [1, 3]
"""


@dataclass
class Mini:
    root: Path
    data_dir: Path
    experiments_dir: Path

    def experiment(self, name: str = "mini", body: str | None = None) -> Path:
        path = self.experiments_dir / f"{name}.toml"
        path.write_text((body or EXPERIMENT).replace("{name}", name), encoding="utf-8")
        return path

    def edit(self, path: Path, old: str, new: str) -> None:
        text = path.read_text(encoding="utf-8")
        assert old in text, f"{old!r} not in {path.name}"
        path.write_text(text.replace(old, new), encoding="utf-8")

    def write_qa(self, items: list[dict]) -> None:
        (self.experiments_dir / "qa.jsonl").write_text(
            "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items), encoding="utf-8"
        )


@pytest.fixture
def mini(tmp_path: Path) -> Mini:
    experiments = tmp_path / "experiments"
    (experiments / "corpus").mkdir(parents=True)
    for name, text in CORPUS.items():
        (experiments / "corpus" / name).write_text(text, encoding="utf-8")
    m = Mini(tmp_path, tmp_path / "var", experiments)
    m.write_qa(QA)
    m.experiment()
    return m


Screen = Callable[..., list[Any]]  # one result for every job
NODE = shutil.which("node")


@pytest.fixture(scope="module")
def screen() -> Screen:
    """The modules the browser loads, run by Node (``screen.mjs``)."""
    if NODE is None:
        if os.environ.get("CI"):
            pytest.fail("these tests need Node")
        pytest.skip("these tests need Node")

    def run(*jobs: dict[str, Any]) -> list[Any]:
        done = subprocess.run(
            [NODE, str(Path(__file__).with_name("screen.mjs")), studio.WEB_DIR.as_uri() + "/"],
            input=json.dumps(jobs),
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        assert done.returncode == 0, done.stderr
        results: list[Any] = json.loads(done.stdout)
        return results

    return run

"""A small neural network that really learns, recorded for the "신경망이 배우는 과정" screen.

The task is to fill in a blank. Every practice sentence has three words; two are shown and the
network guesses the third ("토끼는 당근을 ( )")::

    h = tanh(mean of A[w] over the shown words + b)     the middle cells
    p = softmax(B h + c)                                 a chance for every word
    loss = -ln p[answer]

``A`` holds the wires from the words to the middle cells, ``B`` those from the middle cells to
the words. Training is plain gradient descent, one problem at a time; the gradient is written
out by hand in :func:`gradient`. Nothing on the screen is made up: it draws the recorded
``A``, ``b``, ``B``, ``c`` and computes the two formulas above from them.

The row ``A[w]`` is where the network has put the word (its embedding). Words that fill the same
blanks end up close together, which is what search by meaning is built on.

The lab's own ways of finding do not use this network; it exists to be looked at.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import numpy as np
from numpy.typing import NDArray

Matrix = NDArray[np.float64]

#: The words by group. The groups only arrange and colour the picture: the network never sees
#: them.
GROUPS: dict[str, tuple[str, ...]] = {
    "동물": ("고양이", "강아지", "토끼", "햄스터"),
    "먹이": ("밥", "사료", "간식", "당근"),
    "자는 곳": ("방석", "상자", "이불"),
    "탈것": ("버스", "택시", "트럭", "기차"),
    "길": ("도로", "시내", "다리"),
    "서는 곳": ("정류장", "주차장", "역"),
    "움직임": ("먹는다", "잔다", "달린다", "선다"),
}
WORDS: tuple[str, ...] = tuple(word for group in GROUPS.values() for word in group)
INDEX = {word: i for i, word in enumerate(WORDS)}

Sentence = tuple[str, str, str]  # who, what or where, does what


def _sentences(table: str) -> tuple[Sentence, ...]:
    """A line ``고양이 강아지: 밥 간식: 먹는다`` stands for every pair of a who and a what."""
    found: list[Sentence] = []
    for line in table.strip().splitlines():
        who, what, does = (part.split() for part in line.split(":"))
        found += [(w, o, does[0]) for w in who for o in what]
    return tuple(found)


PRACTICE = _sentences("""
    고양이: 밥 사료 간식: 먹는다
    강아지: 밥 사료: 먹는다
    토끼: 밥 사료 당근: 먹는다
    햄스터: 사료 간식 당근: 먹는다
    고양이: 방석 상자 이불: 잔다
    강아지: 방석 이불: 잔다
    토끼: 상자 이불: 잔다
    햄스터: 방석 상자: 잔다
    버스: 도로 시내 다리: 달린다
    택시: 도로 시내: 달린다
    트럭: 도로 다리: 달린다
    기차: 다리: 달린다
    버스: 정류장 역: 선다
    택시: 정류장 주차장 역: 선다
    트럭: 주차장: 선다
    기차: 역: 선다
""")
#: Kept away from the training: does the network only repeat what it has seen?
NEW = _sentences("""
    강아지: 간식: 먹는다
    햄스터: 이불: 잔다
    토끼: 방석: 잔다
    택시: 다리: 달린다
    트럭: 시내: 달린다
""")

HIDDEN = 12
RATE = 0.1
ROUNDS = 60  # times the whole practice is repeated
START_SCALE = 0.3
DEFAULT_SEED = 7  # of the network on the screen; others learn as well (tests/test_sim.py)
#: The state is kept after so many problems of the first round, and after so many rounds.
_KEPT_PROBLEMS = (0, 1, 10, 25, 50, 75)
_KEPT_ROUNDS = (1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 26, 34, 45, ROUNDS)

QUESTION = ("강아지", "밥")
#: Sentences to look through with the question; none has the word 밥.
PASSAGES: tuple[Sentence, ...] = (
    ("강아지", "사료", "먹는다"),
    ("강아지", "이불", "잔다"),
    ("고양이", "방석", "잔다"),
    ("버스", "도로", "달린다"),
    ("택시", "정류장", "선다"),
    ("기차", "다리", "달린다"),
)


@dataclass(frozen=True)
class Problem:
    sentence: Sentence
    blank: int  # position of the hidden word

    @property
    def shown(self) -> tuple[int, ...]:
        return tuple(INDEX[w] for i, w in enumerate(self.sentence) if i != self.blank)

    @property
    def answer(self) -> int:
        return INDEX[self.sentence[self.blank]]


#: The problem solved first, so that a single correction can be shown on its own.
FIRST = Problem(("토끼", "당근", "먹는다"), 2)

_KNOWN = frozenset(tuple(sorted(INDEX[w] for w in s)) for s in (*PRACTICE, *NEW))


@dataclass
class Network:
    a: Matrix  # words x cells
    b: Matrix  # cells
    out: Matrix  # words x cells
    c: Matrix  # words

    @classmethod
    def start(cls, seed: int) -> Network:
        rng = np.random.default_rng(seed)
        size = (len(WORDS), HIDDEN)
        return cls(
            rng.normal(0.0, START_SCALE, size),
            np.zeros(HIDDEN),
            rng.normal(0.0, START_SCALE, size),
            np.zeros(len(WORDS)),
        )

    def forward(self, shown: Sequence[int]) -> tuple[Matrix, Matrix]:
        """The brightness of the middle cells and the chance of every word."""
        h = np.tanh(self.a[list(shown)].mean(axis=0) + self.b)
        z = self.out @ h + self.c
        p = np.exp(z - z.max())
        return h, p / p.sum()

    def guess(self, shown: Sequence[int]) -> int:
        return int(self.forward(shown)[1].argmax())

    def copy(self) -> Network:
        return Network(self.a.copy(), self.b.copy(), self.out.copy(), self.c.copy())


def gradient(net: Network, problem: Problem) -> Network:
    """The slope of ``-ln p[answer]`` in every number of the network::

    dL/dz = p - onehot(answer)          dL/dB = dL/dz h^T      dL/dc = dL/dz
    dL/du = (B^T dL/dz) (1 - h^2)       dL/db = dL/du          dL/dA[w] = dL/du / n_shown
    """
    h, p = net.forward(problem.shown)
    dz = p.copy()
    dz[problem.answer] -= 1.0
    du = (net.out.T @ dz) * (1.0 - h * h)
    da = np.zeros_like(net.a)
    for word in problem.shown:
        da[word] += du / len(problem.shown)
    return Network(da, du, np.outer(dz, h), dz)


def _improve(net: Network, problem: Problem) -> None:
    slope = gradient(net, problem)
    net.a -= RATE * slope.a
    net.b -= RATE * slope.b
    net.out -= RATE * slope.out
    net.c -= RATE * slope.c


def problems(sentences: Iterable[Sentence]) -> list[Problem]:
    return [Problem(s, blank) for s in sentences for blank in range(3)]


def fits(shown: Sequence[int], word: int) -> bool:
    """Whether a word in the blank gives one of the sentences, practised or new."""
    return tuple(sorted((*shown, word))) in _KNOWN


def new_problems() -> list[Problem]:
    """Problems of the new sentences whose two shown words were never seen together."""
    seen = {tuple(sorted(p.shown)) for p in problems(PRACTICE)}
    return [p for p in problems(NEW) if tuple(sorted(p.shown)) not in seen]


def solved(net: Network, asked: Iterable[Problem]) -> int:
    """How many problems get a word that makes one of the sentences."""
    return sum(fits(p.shown, net.guess(p.shown)) for p in asked)


def _loss(net: Network, asked: Sequence[Problem]) -> float:
    return float(-np.mean([np.log(net.forward(p.shown)[1][p.answer]) for p in asked]))


def train(seed: int) -> list[tuple[int, Network]]:
    """The network after so many solved problems, from the start to the end of the training."""
    practice = problems(PRACTICE)
    net = Network.start(seed)
    order = np.random.default_rng([seed, 1])
    kept = {*_KEPT_PROBLEMS, *(n * len(practice) for n in _KEPT_ROUNDS)}
    history = [(0, net.copy())]
    done = 0
    for round_ in range(ROUNDS):
        turn = [practice[i] for i in order.permutation(len(practice))]
        if round_ == 0:
            turn.sort(key=lambda p: p != FIRST)  # stable: the others stay shuffled
        for problem in turn:
            _improve(net, problem)
            done += 1
            if done in kept:
                history.append((done, net.copy()))
    return history


def _axes(points: Matrix) -> tuple[Matrix, Matrix, float]:
    """The three directions in which the points differ most (principal components), with their
    mean and the share of the variance they keep. The sign of each direction is fixed so that
    its largest entry is positive."""
    mean = points.mean(axis=0)
    _, s, vt = np.linalg.svd(points - mean, full_matrices=False)
    axes = vt[:3]
    signs = np.where(axes[np.arange(3), np.abs(axes).argmax(axis=1)] < 0, -1.0, 1.0)
    return mean, axes * signs[:, None], float((s[:3] ** 2).sum() / (s**2).sum())


def likeness(net: Network) -> Matrix:
    """The cosine of every two words' places: 1 in the same direction, 0 unrelated."""
    unit = net.a / np.linalg.norm(net.a, axis=1, keepdims=True)
    return np.asarray(unit @ unit.T)


def _has_final_consonant(word: str) -> bool:
    return (ord(word[-1]) - 0xAC00) % 28 != 0


def written(sentence: Sentence) -> tuple[str, str, str]:
    """The sentence with its particles: ("토끼는", "당근을", "먹는다")."""
    who, what, does = sentence
    where = {"잔다": "에서", "선다": "에"}.get(does)
    particle = where or ("을" if _has_final_consonant(what) else "를")
    return who + ("은" if _has_final_consonant(who) else "는"), what + particle, does


def _text(sentence: Sentence) -> str:
    return " ".join(written(sentence)) + "."


def find(alike: Matrix) -> dict[str, Any]:
    """Looks for the sentence closest to the question, word by word: every word of the question
    takes the word of the sentence most like it, and the score is the mean of these. Sentences
    that say it with another word are found too."""
    rows: list[dict[str, Any]] = []
    for passage in PASSAGES:
        pairs = []
        for word in QUESTION:
            own = INDEX[word]
            best = max((INDEX[w] for w in passage), key=lambda other: alike[own, other])
            pairs.append({"word": own, "like": best, "likeness": round(float(alike[own, best]), 3)})
        rows.append(
            {
                "words": [INDEX[w] for w in passage],
                "text": _text(passage),
                "pairs": pairs,
                "score": round(sum(pair["likeness"] for pair in pairs) / len(pairs), 3),
                "same_words": len(set(passage) & set(QUESTION)),
            }
        )
    rows.sort(key=lambda row: -row["score"])
    return {"question": [INDEX[w] for w in QUESTION], "passages": rows}


def _rounded(values: Matrix, digits: int = 4) -> Any:
    return np.round(values, digits).tolist()


@lru_cache(maxsize=8)
def learning_view(seed: int = DEFAULT_SEED) -> dict[str, Any]:
    """Everything the screen draws. The same seed always gives the same numbers."""
    history = train(seed)
    last = history[-1][1]
    practice, new = problems(PRACTICE), new_problems()
    mean, axes, share = _axes(last.a)
    size = float(np.abs((last.a - mean) @ axes.T).max())
    alike = likeness(last)
    return {
        "seed": seed,
        "groups": list(GROUPS),
        "words": [
            {"text": word, "group": g} for g, words in enumerate(GROUPS.values()) for word in words
        ],
        "cells": HIDDEN,
        "rounds": ROUNDS,
        "sentences": [_text(s) for s in PRACTICE],
        "new_sentences": [_text(s) for s in NEW],
        "problems": [  # two shown words and the answer; the one solved first comes first
            [*p.shown, p.answer] for p in sorted(practice, key=lambda p: p != FIRST)
        ],
        "new": len(new),
        "first": {
            "parts": list(written(FIRST.sentence)),
            "blank": FIRST.blank,
            "shown": list(FIRST.shown),
            "answer": FIRST.answer,
        },
        "known": sorted(_KNOWN),  # word triples that make one of the sentences
        "history": [
            {
                "solved": done,
                "right": solved(net, practice),
                "right_new": solved(net, new),
                "loss": round(_loss(net, practice), 3),
                "a": _rounded(net.a),
                "b": _rounded(net.b),
                "out": _rounded(net.out),
                "c": _rounded(net.c),
                "places": _rounded((net.a - mean) @ axes.T / size, 3),
            }
            for done, net in history
        ],
        "places_share": round(share, 3),
        "likeness": _rounded(alike, 3),
        "find": find(alike),
    }

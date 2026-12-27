"""Tokenizer written directly (no morphological analyzer).

Korean has no spaces between a noun and its particle ("검색은", "검색을"), so whole words match
poorly. The default ``mixed`` tokenizer keeps Latin letters and digits as whole lower-cased
words and cuts Hangul/Kana/Han runs into overlapping character n-grams, a standard baseline for
CJK retrieval. The tokenizer is a setting of the experiment, so other choices can be compared.

By default a run gives its first character and then its bigrams ("값을" -> 값, 값을;
``lead_syllable``). Bigrams alone would make every one-syllable word unfindable: the question
"값" is the token 값, but the text "값을" would only hold the bigram 값을. A one-syllable noun
stands at the start of its run (the particle follows it), so the first character is enough.
Adding every single character instead (``ngram_min = 1``) also finds such words, but each
question then matches most chunks through common syllables; on the example corpus that ranked
worse than both alternatives (see rag/README.md).

Stopwords are compared after the same normalization as the text. One removes (a) a Latin word or
a whole Hangul/Kana/Han run equal to it, before any n-gram is cut, and (b) any token equal to
it. So "그리고" removes the word 그리고, and "이" removes the syllable 이 where it stands alone or
leads a run, but the bigram 인은 of "색인은" stays whatever the stopwords: without a
morphological analyzer a particle cannot be told from the last syllable of a word.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from typing import Any

from .errors import ConfigError

_CJK = "\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff"
_MIXED = re.compile(rf"(?P<cjk>[{_CJK}]+)|(?P<word>[^\W_{_CJK}]+)")
_WORD = re.compile(r"[^\W_]+")
_UNBROKEN = re.compile(r"\S+")
# A character with what combines with it: marks above or below, or the letters of one syllable.
_CLUSTER = re.compile(
    r"[\u1100-\u115f\ua960-\ua97f]+[\u1160-\u11a7\ud7b0-\ud7c6]*[\u11a8-\u11ff\ud7cb-\ud7fb]*"
    r"|.[\u0300-\u036f\u3099\u309a\uff9e\uff9f]*",
    re.DOTALL,
)

KINDS = ("mixed", "word", "char_ngram")
# Dots that Korean and Japanese text put between words (가운뎃점). They sit inside the letter
# ranges above (U+318D becomes U+119E under NFKC), so they are turned into spaces first.
_MIDDLE_DOTS = str.maketrans(dict.fromkeys("\u318d\u119e\u30fb\u00b7\u2027\u2219", " "))
_DEFAULTS: dict[str, Any] = {
    "kind": "mixed",
    "ngram_min": 2,
    "ngram_max": 2,
    "lead_syllable": True,
    "lowercase": True,
    "stopwords": [],
}


def normalize_tokenizer_config(raw: Mapping[str, Any] | None) -> dict[str, Any]:
    """Fill defaults and validate. The result is JSON-ready and stable for hashing: settings
    that produce the same tokens normalize to the same dictionary (stopwords are stored in their
    normalized form; the n-gram sizes are reset for ``word``, which does not use them)."""
    raw = dict(raw or {})
    unknown = set(raw) - set(_DEFAULTS)
    if unknown:
        raise ConfigError(f"tokenizer: unknown setting(s) {sorted(unknown)}")
    cfg = {**_DEFAULTS, **raw}
    if cfg["kind"] not in KINDS:
        raise ConfigError(f"tokenizer.kind must be one of {KINDS}, got {cfg['kind']!r}")
    for name in ("ngram_min", "ngram_max"):
        if isinstance(cfg[name], bool) or not isinstance(cfg[name], int) or cfg[name] < 1:
            raise ConfigError(f"tokenizer.{name} must be an integer of 1 or more")
    if cfg["ngram_min"] > cfg["ngram_max"]:
        raise ConfigError("tokenizer.ngram_min must not exceed tokenizer.ngram_max")
    for name in ("lowercase", "lead_syllable"):
        if not isinstance(cfg[name], bool):
            raise ConfigError(f"tokenizer.{name} must be true or false")
    stop = cfg["stopwords"]
    if not isinstance(stop, list) or not all(isinstance(s, str) and s for s in stop):
        raise ConfigError("tokenizer.stopwords must be a list of non-empty strings")
    cfg["stopwords"] = sorted({normalize_text(s, lowercase=cfg["lowercase"]) for s in stop})
    if cfg["kind"] == "word":
        cfg["ngram_min"], cfg["ngram_max"] = _DEFAULTS["ngram_min"], _DEFAULTS["ngram_max"]
    if cfg["kind"] == "word" or cfg["ngram_min"] == 1:
        cfg["lead_syllable"] = _DEFAULTS["lead_syllable"]  # no effect there: unigrams cover it
    return cfg


def normalize_text(text: str, *, lowercase: bool = True) -> str:
    """NFKC (full-width forms, composed Hangul), middle dots to spaces, optional case folding."""
    text = unicodedata.normalize("NFKC", text.translate(_MIDDLE_DOTS)).translate(_MIDDLE_DOTS)
    return text.casefold() if lowercase else text


class Tokenizer:
    def __init__(self, config: Mapping[str, Any] | None = None) -> None:
        self.config = normalize_tokenizer_config(config)
        self._kind: str = self.config["kind"]
        self._nmin: int = self.config["ngram_min"]
        self._nmax: int = self.config["ngram_max"]
        self._lower: bool = self.config["lowercase"]
        self._lead: bool = self.config["lead_syllable"] and self._nmin > 1
        self._stop = frozenset(
            normalize_text(s, lowercase=self._lower) for s in self.config["stopwords"]
        )

    def tokenize(self, text: str) -> list[str]:
        text = normalize_text(text, lowercase=self._lower)
        out: list[str] = []
        stop = self._stop
        if self._kind == "word":
            out = _WORD.findall(text)
        elif self._kind == "char_ngram":
            for run in _WORD.findall(text):
                if run not in stop:
                    out.extend(self._ngrams(run))
        else:
            for m in _MIXED.finditer(text):
                if m.group() in stop:
                    continue
                if m.lastgroup == "cjk":
                    out.extend(self._ngrams(m.group()))
                else:
                    out.append(m.group())
        if stop:
            out = [t for t in out if t not in stop]
        return out

    def spans(self, text: str) -> list[tuple[str, int, int]]:
        """The tokens of :meth:`tokenize`, in the same order, each with the part of ``text`` it
        was cut from. A word (up to the next space) is left out in the rare case that
        normalizing it piece by piece differs from normalizing it whole ("ㅠㅅㅠ", whose last
        two letters would become one syllable), so a position is never wrong."""
        return [
            (token, word.start() + start, word.start() + end)
            for word in _UNBROKEN.finditer(text)
            for token, start, end in self._spans_of(word.group())
        ]

    def _spans_of(self, text: str) -> list[tuple[str, int, int]]:
        clusters = list(_CLUSTER.finditer(text))
        pieces = [normalize_text(m.group(), lowercase=self._lower) for m in clusters]
        joined = "".join(pieces)
        if joined != normalize_text(text, lowercase=self._lower):
            return []
        origin = [m.span() for m, piece in zip(clusters, pieces, strict=True) for _ in piece]
        out: list[tuple[str, int, int]] = []
        pattern = _MIXED if self._kind == "mixed" else _WORD
        for m in pattern.finditer(joined):
            run, at = m.group(), m.start()
            cut = [(run, 0)]
            if self._kind != "word" and run in self._stop:
                continue
            if self._kind == "char_ngram" or m.lastgroup == "cjk":
                cut = self._cut(run)
            out += [
                (token, origin[at + i][0], origin[at + i + len(token) - 1][1])
                for token, i in cut
                if token not in self._stop
            ]
        return out

    def _cut(self, run: str) -> list[tuple[str, int]]:
        """:meth:`_ngrams` with the position of each inside the run."""
        if len(run) < self._nmin:
            return [(run, 0)]
        grams = [(run[0], 0)] if self._lead else []
        for n in range(self._nmin, self._nmax + 1):
            grams += [(run[i : i + n], i) for i in range(len(run) - n + 1)]
        return grams

    def _ngrams(self, run: str) -> list[str]:
        """Overlapping n-grams of a run; a run shorter than ``ngram_min`` is kept whole. With
        ``lead_syllable`` the first character of the run comes first as a token of its own."""
        if len(run) < self._nmin:
            return [run]
        grams: list[str] = [run[0]] if self._lead else []
        for n in range(self._nmin, self._nmax + 1):
            grams.extend(run[i : i + n] for i in range(len(run) - n + 1))
        return grams

"""Generate stage: answer each question from the best chunks, with citations.

- ``extractive`` (default, no model): quote the sentences that cover most of the question.
- ``ollama``: send the prompt to a local language model.
- ``none``: the stage is turned off.

Marker ``[n]`` in an answer always refers to the n-th context (from 1). ``Answer.prompt`` holds
the prompt a language model receives, also for the extractive generator, so it can be inspected.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from time import perf_counter
from typing import Any

from ..adapters.ollama import DEFAULT_BASE_URL, OllamaClient
from ..core.config import check_keys, opt_float, opt_int, opt_str, table
from ..core.errors import ConfigError, DataError
from ..core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    RESULTS_FILE,
    Answer,
    Chunk,
    Citation,
    read_chunks,
    read_query_results,
    write_jsonl,
)
from ..core.protocols import Generation, Generator
from ..core.stage import StageContext
from ..core.textutil import split_sentences
from ..core.tokenize import Tokenizer, normalize_tokenizer_config

VERSION = "3"  # 3: no zero-score sentences, normalized abstain match, truncated_sources in info

ABSTAIN_TEXT = "제공된 자료에서 근거를 찾지 못했습니다."

KINDS = ("extractive", "ollama", "none")
_COMMON_KEYS = {"kind", "max_contexts", "max_context_chars"}
_KIND_KEYS: dict[str, set[str]] = {
    "extractive": {"max_sentences", "min_score", "tokenizer"},
    "ollama": {"model", "base_url", "timeout_s", "temperature", "seed"},
}
_DUPLICATE_JACCARD = 0.8
_MARKER = re.compile(r"\[(\d+)\]")


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate; settings of another ``kind`` are rejected."""
    where = "[generate]"
    kind = opt_str(raw, "kind", "extractive", where, choices=KINDS)
    allowed = {"kind"} if kind == "none" else _COMMON_KEYS | _KIND_KEYS[kind]
    check_keys(raw, allowed, f"{where} with kind = {kind!r}")
    if kind == "none":
        return {"kind": "none"}
    cfg: dict[str, Any] = {
        "kind": kind,
        "max_contexts": opt_int(raw, "max_contexts", 5, where, minimum=1, maximum=20),
        "max_context_chars": opt_int(raw, "max_context_chars", 1200, where, minimum=100),
    }
    if kind == "extractive":
        cfg["max_sentences"] = opt_int(raw, "max_sentences", 3, where, minimum=1, maximum=10)
        cfg["min_score"] = opt_float(raw, "min_score", 0.1, where, minimum=0.0, maximum=1.0)
        cfg["tokenizer"] = normalize_tokenizer_config(table(raw, "tokenizer", where))
        return cfg
    model = opt_str(raw, "model", "", where)
    if not model.strip():
        raise ConfigError(f"{where}: model is required for kind = 'ollama' (e.g. \"llama3.2\")")
    cfg["model"] = model
    cfg["base_url"] = opt_str(raw, "base_url", DEFAULT_BASE_URL, where)
    cfg["timeout_s"] = opt_float(raw, "timeout_s", 120.0, where)
    if cfg["timeout_s"] <= 0:
        raise ConfigError(f"{where}: timeout_s must be greater than 0")
    cfg["temperature"] = opt_float(raw, "temperature", 0.0, where, minimum=0.0)
    cfg["seed"] = opt_int(raw, "seed", 0, where)
    return cfg


def enabled(config: Mapping[str, Any]) -> bool:
    return bool(config["kind"] != "none")


def build_prompt(query: str, contexts: Sequence[Chunk], config: Mapping[str, Any]) -> str:
    """Instructions, then the numbered sources (each cut to ``max_context_chars``), then the
    question."""
    limit = int(config["max_context_chars"])
    lines = [
        "아래에 번호가 붙은 자료만 근거로 삼아 질문에 답하세요.",
        "각 문장 뒤에는 근거 자료의 번호를 [n] 형식으로 표시하세요.",
        f'자료에 답이 없으면 다른 말 없이 정확히 "{ABSTAIN_TEXT}"라고만 답하세요.',
        "",
        "자료:",
    ]
    for number, chunk in enumerate(contexts, start=1):
        header = f"[{number}] {chunk.source_path}"
        if chunk.heading_path:
            header += " > " + " > ".join(chunk.heading_path)
        lines += [header, chunk.text[:limit], ""]
    if not contexts:
        lines += ["(없음)", ""]
    lines += [f"질문: {query}", "답:"]
    return "\n".join(lines)


def _truncated_sources(contexts: Sequence[Chunk], config: Mapping[str, Any]) -> list[int]:
    """Ascending 1-based numbers of the sources longer than ``max_context_chars``."""
    limit = int(config["max_context_chars"])
    return [n for n, chunk in enumerate(contexts, start=1) if len(chunk.text) > limit]


def _normalize_reply(text: str) -> str:
    """``text`` after NFKC, without ``[n]`` markers, whitespace and punctuation (category P*)."""
    text = _MARKER.sub("", unicodedata.normalize("NFKC", text))
    return "".join(
        ch for ch in text if not ch.isspace() and not unicodedata.category(ch).startswith("P")
    )


def _no_context(query: str, config: Mapping[str, Any]) -> Generation:
    """With nothing to quote there is nothing to answer: abstain without using any model."""
    info: dict[str, Any] = {"kind": config["kind"], "model": config.get("model")}
    info["truncated_sources"] = []
    if config["kind"] == "extractive":
        info["sentences"] = []
    else:
        info["invalid_markers"] = []
        info["abstain_phrase_in_answer"] = False
    return Generation(ABSTAIN_TEXT, True, (), build_prompt(query, [], config), info)


@dataclass(frozen=True)
class _Sentence:
    context: int  # 0-based context number
    position: int  # order of the sentence inside its context
    text: str
    tokens: frozenset[str]


class ExtractiveGenerator:
    """Answers by quoting sentences. Over the N candidate sentences, with df(t) = number of
    candidates containing t::

        w(t)     = ln(1 + N / df(t))        (ln(1 + N) for a question token found nowhere)
        score(s) = sum_{t in Q and s} w(t) / sum_{t in Q} w(t)     (0 when Q is empty)

    Sentences are taken greedily by score (ties: earlier context, then earlier position), skipping
    those with score <= 0 (whatever ``min_score`` is), those below ``min_score`` and those with
    token-set Jaccard >= 0.8 to one already taken.
    """

    kind = "extractive"

    def __init__(self, config: Mapping[str, Any]) -> None:
        self._config = dict(config)
        self._tokenizer = Tokenizer(config["tokenizer"])

    def _candidates(self, contexts: Sequence[Chunk]) -> list[_Sentence]:
        """Sentences of each source, read from the same cut of its text that the prompt shows."""
        limit = int(self._config["max_context_chars"])
        out: list[_Sentence] = []
        for c, chunk in enumerate(contexts):
            shown = chunk.text[:limit]
            for position, (start, end) in enumerate(split_sentences(shown)):
                text = shown[start:end]
                tokens = self._tokenizer.tokenize(text)
                if len(tokens) >= 2:
                    out.append(_Sentence(c, position, text, frozenset(tokens)))
        return out

    def _scores(self, query: str, sentences: Sequence[_Sentence]) -> list[float]:
        question = sorted(set(self._tokenizer.tokenize(query)))
        n = len(sentences)
        df = Counter(t for s in sentences for t in s.tokens)
        weight = {t: math.log(1 + n / df[t]) if df[t] else math.log(1 + n) for t in question}
        total = sum(weight[t] for t in question)
        if total <= 0:
            return [0.0] * n
        return [sum(weight[t] for t in question if t in s.tokens) / total for s in sentences]

    def generate(self, query: str, contexts: Sequence[Chunk]) -> Generation:
        contexts = list(contexts)[: self._config["max_contexts"]]
        if not contexts:
            return _no_context(query, self._config)
        prompt = build_prompt(query, contexts, self._config)
        sentences = self._candidates(contexts)
        scored = sorted(
            zip(self._scores(query, sentences), sentences, strict=True),
            key=lambda item: (-item[0], item[1].context, item[1].position),
        )
        selected: list[tuple[float, _Sentence]] = []
        for score, sentence in scored:
            if len(selected) >= self._config["max_sentences"]:
                break
            if score <= 0 or score < self._config["min_score"]:
                break  # sorted by score: all later ones are lower
            duplicate = any(
                len(sentence.tokens & other.tokens) / len(sentence.tokens | other.tokens)
                >= _DUPLICATE_JACCARD
                for _, other in selected
            )
            if not duplicate:
                selected.append((score, sentence))
        selected.sort(key=lambda item: (item[1].context, item[1].position))
        info: dict[str, Any] = {
            "kind": self.kind,
            "model": None,
            "truncated_sources": _truncated_sources(contexts, self._config),
            "sentences": [
                {"marker": s.context + 1, "score": score, "text": s.text} for score, s in selected
            ],
        }
        if not selected:
            return Generation(ABSTAIN_TEXT, True, (), prompt, info)
        answer = " ".join(f"{s.text} [{s.context + 1}]" for _, s in selected)
        citations = tuple(
            Citation(marker=c + 1, chunk_id=contexts[c].chunk_id)
            for c in sorted({s.context for _, s in selected})
        )
        return Generation(answer, False, citations, prompt, info)


class OllamaGenerator:
    """Sends the prompt to a language model and reads the ``[n]`` markers out of the reply.

    The reply abstains when, after ``_normalize_reply``, it equals the normalized
    ``ABSTAIN_TEXT``; an abstaining reply has no citations. A longer reply that contains the
    phrase is an answer and sets ``info["abstain_phrase_in_answer"]``. A paraphrase (for example
    "제공된 자료에서는 근거를 ...") is deliberately treated as an answer.
    """

    kind = "ollama"

    def __init__(self, config: Mapping[str, Any], client: Any) -> None:
        self._config = dict(config)
        self._client = client

    def generate(self, query: str, contexts: Sequence[Chunk]) -> Generation:
        contexts = list(contexts)[: self._config["max_contexts"]]
        if not contexts:
            return _no_context(query, self._config)
        prompt = build_prompt(query, contexts, self._config)
        model = self._config["model"]
        reply = self._client.chat(
            model,
            [{"role": "user", "content": prompt}],
            options={
                "temperature": self._config["temperature"],
                "seed": self._config["seed"],
            },
        ).strip()
        markers = sorted({int(m) for m in _MARKER.findall(reply)})
        valid = [n for n in markers if 1 <= n <= len(contexts)]
        normalized, abstain = _normalize_reply(reply), _normalize_reply(ABSTAIN_TEXT)
        abstained = normalized == abstain
        info: dict[str, Any] = {
            "kind": self.kind,
            "model": model,
            "truncated_sources": _truncated_sources(contexts, self._config),
            "invalid_markers": [n for n in markers if n not in valid],
            "abstain_phrase_in_answer": not abstained and abstain in normalized,
        }
        cited = [] if abstained else valid
        citations = tuple(Citation(marker=n, chunk_id=contexts[n - 1].chunk_id) for n in cited)
        return Generation(reply, abstained, citations, prompt, info)


def make_generator(config: Mapping[str, Any], *, client: Any = None) -> Generator:
    """The generator for a normalized config. ``client`` replaces the Ollama client."""
    kind = config["kind"]
    if kind == "extractive":
        return ExtractiveGenerator(config)
    if kind == "ollama":
        if client is None:
            client = OllamaClient(config["base_url"], timeout_s=config["timeout_s"])
        return OllamaGenerator(config, client)
    raise ConfigError(f"[generate]: kind {kind!r} has no generator")


def run(ctx: StageContext) -> None:
    """Answer every question of the ranking and write ``answers.jsonl``."""
    queries = read_query_results(ctx.inputs["ranking"].file(RESULTS_FILE))
    chunks = {c.chunk_id: c for c in read_chunks(ctx.inputs["chunks"].file(CHUNKS_FILE))}
    generator = make_generator(ctx.config)

    answers: list[Answer] = []
    for q in queries:
        ids = [h.chunk_id for h in q.hits[: ctx.config["max_contexts"]]]
        missing = [i for i in ids if i not in chunks]
        if missing:
            raise DataError(
                f"generate: ranked chunk {missing[0]!r} is not among the chunks; "
                "the ranking and the chunks come from different runs"
            )
        started = perf_counter()
        if ids:
            result = generator.generate(q.query, [chunks[i] for i in ids])
        else:
            result = _no_context(q.query, ctx.config)
        elapsed = (perf_counter() - started) * 1000
        answers.append(
            Answer(
                query_id=q.query_id,
                query=q.query,
                answer=result.answer,
                abstained=result.abstained,
                citations=result.citations,
                context_chunk_ids=tuple(ids),
                prompt=result.prompt,
                generator=result.info,
                timing_ms={"generate": elapsed},
            )
        )

    write_jsonl(ctx.out_dir / ANSWERS_FILE, (a.to_dict() for a in answers))
    n_citations = sum(len(a.citations) for a in answers)
    ctx.stats.update(
        kind=ctx.config["kind"],
        model=ctx.config.get("model"),
        n_queries=len(answers),
        n_abstained=sum(a.abstained for a in answers),
        avg_citations=n_citations / len(answers) if answers else 0.0,
    )

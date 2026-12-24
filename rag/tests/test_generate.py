from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    RESULTS_FILE,
    Chunk,
    Hit,
    QueryResult,
    read_answers,
    read_query_results,
    write_jsonl,
)
from aibw_rag.core.stage import Lab, StageContext
from aibw_rag.stages import generate, rerank


def chunk(cid: str, text: str, headings: tuple[str, ...] = ()) -> Chunk:
    return Chunk(cid, "d", f"{cid}.md", 0, 0, len(text), text, headings)


def config(**raw: Any) -> dict[str, Any]:
    return generate.normalize_config(raw)


class FakeClient:
    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.calls: list[dict[str, Any]] = []

    def chat(
        self,
        model: str,
        messages: Sequence[Mapping[str, str]],
        *,
        options: Mapping[str, Any] | None = None,
    ) -> str:
        self.calls.append({"model": model, "messages": messages, "options": options})
        return self.reply


DOCS = [
    chunk("guide", "청킹은 문서를 나눈다. 임베딩 벡터는 파일에 저장한다.", ("설계", "저장")),
    chunk("weather", "오늘 날씨는 맑다."),
]


def test_prompt_holds_sources_question_and_instruction() -> None:
    prompt = generate.build_prompt("임베딩은 어디에 저장하나요?", DOCS, config())
    assert "[1] guide.md > 설계 > 저장\n" + DOCS[0].text in prompt
    assert "[2] weather.md\n" + DOCS[1].text in prompt
    assert "임베딩은 어디에 저장하나요?" in prompt
    assert generate.ABSTAIN_TEXT in prompt and "[n]" in prompt


def test_prompt_cuts_long_chunks() -> None:
    long = chunk("long", "가" * 150 + "끝")
    prompt = generate.build_prompt("q", [long], config(max_context_chars=100))
    assert "가" * 100 in prompt and "가" * 101 not in prompt


def test_extractive_answers_korean_question_with_citation() -> None:
    generator = generate.make_generator(config(max_sentences=1))
    out = generator.generate("임베딩은 어디에 저장하나요?", DOCS[::-1])
    assert out.answer == "임베딩 벡터는 파일에 저장한다. [2]"
    assert not out.abstained
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(2, "guide")]
    assert out.info["kind"] == "extractive" and out.info["model"] is None
    assert out.info["sentences"][0]["marker"] == 2
    assert out.prompt == generate.build_prompt("임베딩은 어디에 저장하나요?", DOCS[::-1], config())


def test_extractive_abstains_on_unrelated_question() -> None:
    out = generate.make_generator(config()).generate("김치찌개 끓이는 법", DOCS)
    assert out.abstained and out.answer == generate.ABSTAIN_TEXT
    assert out.citations == () and out.info["sentences"] == []


FRUIT = [chunk("f", "apple pie. apple tart. banana split.")]


def test_score_arithmetic_and_output_order() -> None:
    # N = 3, df(apple) = 2, df(banana) = 1: w = ln 2.5 and ln 4, whose sum is ln 10.
    out = generate.make_generator(config()).generate("apple banana", FRUIT)
    assert [s["text"] for s in out.info["sentences"]] == [
        "apple pie.",
        "apple tart.",
        "banana split.",
    ]
    assert [s["score"] for s in out.info["sentences"]] == pytest.approx(
        [math.log10(2.5), math.log10(2.5), math.log10(4)]
    )
    assert out.answer == "apple pie. [1] apple tart. [1] banana split. [1]"
    assert len(out.citations) == 1


def test_score_of_question_token_found_nowhere() -> None:
    # w(zebra) = ln(1 + 3) = ln 4, so "apple pie" covers ln 2.5 / ln 10.
    out = generate.make_generator(config()).generate("apple zebra", FRUIT)
    assert [s["score"] for s in out.info["sentences"]] == pytest.approx([math.log10(2.5)] * 2)


def test_max_sentences_takes_best_then_earliest() -> None:
    out = generate.make_generator(config(max_sentences=2)).generate("apple banana", FRUIT)
    assert out.answer == "apple pie. [1] banana split. [1]"


def test_min_score_and_short_sentences() -> None:
    out = generate.make_generator(config(min_score=0.5)).generate("apple banana", FRUIT)
    assert out.answer == "banana split. [1]"
    short = generate.make_generator(config()).generate("apple", [chunk("s", "apple.")])
    assert short.abstained  # a one-token sentence is not a candidate
    assert generate.make_generator(config()).generate("?!", FRUIT).abstained


def test_near_duplicates_are_skipped_at_jaccard_0_8() -> None:
    generator = generate.make_generator(config())
    # 4 shared of 5 tokens = 0.8 -> skipped
    dup = chunk("x", "alpha beta gamma delta.\nalpha beta gamma delta eps.")
    assert generator.generate("alpha", [dup]).answer == "alpha beta gamma delta. [1]"
    # 3 shared of 4 tokens = 0.75 -> kept
    near = chunk("y", "alpha beta gamma.\nalpha beta gamma delta.")
    assert len(generator.generate("alpha", [near]).info["sentences"]) == 2


def test_max_contexts_limits_generator_and_prompt() -> None:
    generator = generate.make_generator(config(max_contexts=1))
    out = generator.generate("임베딩 벡터 저장", DOCS[::-1])
    assert out.abstained
    assert "guide.md" not in out.prompt


def test_ollama_parses_citations_and_passes_options() -> None:
    client = FakeClient("  파일에 저장합니다 [2][1]. 또 [2] 그리고 [7], [0].\n")
    cfg = config(kind="ollama", model="m", temperature=0.5, seed=3)
    out = generate.make_generator(cfg, client=client).generate("어디?", DOCS)
    assert out.answer == "파일에 저장합니다 [2][1]. 또 [2] 그리고 [7], [0]."
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(1, "guide"), (2, "weather")]
    assert out.info == {
        "kind": "ollama",
        "model": "m",
        "truncated_sources": [],
        "invalid_markers": [0, 7],
        "abstain_phrase_in_answer": False,
    }
    assert not out.abstained
    assert client.calls[0]["model"] == "m"
    assert client.calls[0]["options"] == {"temperature": 0.5, "seed": 3}
    assert client.calls[0]["messages"] == [{"role": "user", "content": out.prompt}]


def test_ollama_abstain_and_empty_contexts() -> None:
    client = FakeClient(generate.ABSTAIN_TEXT)
    generator = generate.make_generator(config(kind="ollama", model="m"), client=client)
    assert generator.generate("q", DOCS).abstained
    assert generator.generate("q", []).abstained
    assert len(client.calls) == 1  # no model call without contexts


def test_settings_and_enabled() -> None:
    assert config()["kind"] == "extractive"
    assert config()["max_contexts"] == 5 and config()["min_score"] == 0.1
    assert generate.normalize_config(config()) == config()
    assert config(kind="ollama", model="m")["base_url"] == "http://127.0.0.1:11434"
    assert config(kind="none") == {"kind": "none"}
    assert not generate.enabled(config(kind="none"))
    assert generate.enabled(config())
    with pytest.raises(ConfigError):
        generate.make_generator(config(kind="none"))


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "gpt"},
        {"kind": "none", "max_contexts": 3},
        {"max_contexts": 0},
        {"max_contexts": 21},
        {"max_context_chars": 99},
        {"max_sentences": 11},
        {"min_score": 1.1},
        {"model": "m"},
        {"kind": "ollama"},
        {"kind": "ollama", "model": "m", "max_sentences": 2},
        {"kind": "ollama", "model": "m", "temperature": -1},
        {"kind": "ollama", "model": "m", "timeout_s": 0},
    ],
)
def test_bad_settings(raw: dict[str, Any]) -> None:
    with pytest.raises(ConfigError):
        generate.normalize_config(raw)


def test_rerank_then_generate_through_the_lab(tmp_path: Path) -> None:
    results = [
        QueryResult(
            "q1", "임베딩 벡터는 어디에 저장하나요?", (Hit("weather", 1, 2.0), Hit("guide", 2, 1.0))
        ),
        QueryResult("q2", "아무 결과도 없는 질문", ()),
    ]

    def chunking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / CHUNKS_FILE, (c.to_dict() for c in DOCS))

    def retrieval(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / RESULTS_FILE, (r.to_dict() for r in results))

    lab = Lab(tmp_path)
    try:
        chunks = lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact
        retrieved = lab.run_stage(stage="retrieve", version="t", config={}, fn=retrieval).artifact
        ranking = lab.run_stage(
            stage="rerank",
            version=rerank.VERSION,
            config=rerank.normalize_config({"kind": "lexical", "weight": 1.0}),
            inputs={"retrieval": retrieved, "chunks": chunks},
            fn=rerank.run,
        )
        answered = lab.run_stage(
            stage="generate",
            version=generate.VERSION,
            config=config(max_contexts=1),
            inputs={"ranking": ranking.artifact, "chunks": chunks},
            fn=generate.run,
        )
        ranked = read_query_results(ranking.artifact.file(RESULTS_FILE))
        answers = read_answers(answered.artifact.file(ANSWERS_FILE))
    finally:
        lab.close()

    assert [h.chunk_id for h in ranked[0].hits] == ["guide", "weather"]
    assert ranked[1].hits == () and set(ranked[0].timing_ms) == {"rerank"}
    assert ranking.stats == {
        "kind": "lexical",
        "n_queries": 2,
        "top_n": 5,
        "avg_rank_shift": 1.0,
        "n_top1_changed": 1,
    }
    assert [a.query_id for a in answers] == ["q1", "q2"]
    assert answers[0].context_chunk_ids == ("guide",)
    assert [c.chunk_id for c in answers[0].citations] == ["guide"]
    assert answers[1].abstained and answers[1].context_chunk_ids == ()
    assert "아무 결과도 없는 질문" in answers[1].prompt
    assert set(answers[0].timing_ms) == {"generate"}
    assert answered.stats == {
        "kind": "extractive",
        "model": None,
        "n_queries": 2,
        "n_abstained": 1,
        "avg_citations": 0.5,
    }


def test_run_rejects_a_ranking_of_other_chunks(tmp_path: Path) -> None:
    def chunking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / CHUNKS_FILE, [DOCS[0].to_dict()])

    def ranked(ctx: StageContext) -> None:
        result = QueryResult("q", "q", (Hit("gone", 1, 1.0),))
        write_jsonl(ctx.out_dir / RESULTS_FILE, [result.to_dict()])

    lab = Lab(tmp_path)
    try:
        inputs = {
            "chunks": lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact,
            "ranking": lab.run_stage(stage="rerank", version="t", config={}, fn=ranked).artifact,
        }
        with pytest.raises(Exception) as failure:
            lab.run_stage(
                stage="generate",
                version=generate.VERSION,
                config=config(),
                inputs=inputs,
                fn=generate.run,
            )
    finally:
        lab.close()
    assert isinstance(failure.value.__cause__, DataError)


def test_extractive_reads_only_the_part_of_a_source_that_the_prompt_shows() -> None:
    hidden = "임베딩 벡터는 파일에 저장한다."
    long = chunk("long", "가나다 라마바 사아자. " * 10 + hidden)
    cut = config(max_context_chars=100)
    assert hidden not in generate.build_prompt("임베딩 벡터는 어디에 저장하나요?", [long], cut)
    answer = generate.ExtractiveGenerator(cut).generate("임베딩 벡터는 어디에 저장하나요?", [long])
    assert answer.abstained and hidden not in answer.answer

    whole = config(max_context_chars=2000)
    answer = generate.ExtractiveGenerator(whole).generate(
        "임베딩 벡터는 어디에 저장하나요?", [long]
    )
    assert answer.answer == f"{hidden} [1]"


# The first question shares no token with the sources; the second has no token at all.
@pytest.mark.parametrize("question", ["Pinecone pricing plan", "???"])
def test_extractive_never_takes_a_zero_score_sentence(question: str) -> None:
    out = generate.make_generator(config(min_score=0.0)).generate(question, DOCS)
    assert out.abstained and out.answer == generate.ABSTAIN_TEXT
    assert out.citations == () and out.info["sentences"] == []


def test_extractive_min_score_zero_keeps_only_matching_sentences() -> None:
    out = generate.make_generator(config(min_score=0.0)).generate("banana", FRUIT)
    assert out.answer == "banana split. [1]"


@pytest.mark.parametrize(
    ("reply", "abstained", "phrase_inside"),
    [
        ("제공된 자료에서 근거를 찾지 못했습니다.", True, False),
        ("제공된 자료에서 근거를 찾지 못했습니다", True, False),
        ('"제공된 자료에서  근거를\n찾지 못했습니다。" [1]', True, False),
        (
            "RRF는 순위를 쓴다 [1]. 다만 가격은 제공된 자료에서 근거를 찾지 못했습니다.",
            False,
            True,
        ),
        ("제공된 자료에서는 근거를 찾지 못했습니다.", False, False),
    ],
)
def test_ollama_abstain_is_an_exact_match_after_normalization(
    reply: str, abstained: bool, phrase_inside: bool
) -> None:
    generator = generate.make_generator(config(kind="ollama", model="m"), client=FakeClient(reply))
    out = generator.generate("q", DOCS)
    assert out.abstained is abstained
    assert out.info["abstain_phrase_in_answer"] is phrase_inside
    if abstained:
        assert out.citations == ()


@pytest.mark.parametrize("kind", ["extractive", "ollama"])
def test_truncated_sources_are_recorded(kind: str) -> None:
    extra = {"model": "m"} if kind == "ollama" else {}
    generator = generate.make_generator(
        config(kind=kind, max_context_chars=100, **extra), client=FakeClient("답 [1]")
    )
    # 100 characters fit exactly; 101 are cut.
    contexts = [chunk("a", "가" * 101), chunk("b", "나" * 100), chunk("c", "다" * 150)]
    assert generator.generate("q", contexts).info["truncated_sources"] == [1, 3]
    assert generator.generate("q", DOCS).info["truncated_sources"] == []
    assert generator.generate("q", []).info["truncated_sources"] == []

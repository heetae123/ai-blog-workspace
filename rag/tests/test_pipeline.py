"""Whole pipeline through the real stages: nothing is injected, every output comes from actually
running parse -> chunk -> embed -> index -> retrieve -> rerank -> generate -> evaluate."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from aibw_rag.core.config import load_experiment
from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    METRICS_FILE,
    read_answers,
    read_chunks,
)
from aibw_rag.core.stage import Lab
from aibw_rag.pipeline import (
    STAGES,
    QuerySession,
    build_plan,
    default_experiments_dir,
    experiment_fingerprint,
    run_experiment,
)

from .conftest import EXPERIMENT, QA, Mini

FULL = ["parse", "chunk", "embed", "index", "retrieve", "rerank", "generate", "evaluate"]


def _statuses(run) -> dict[str, str]:
    return {r.stage: r.status for r in run.results}


def _metrics(run) -> dict:
    return json.loads(run.result("evaluate").artifact.file(METRICS_FILE).read_text("utf-8"))


def test_full_run_then_everything_is_reused(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    first = run_experiment(lab, cfg)
    assert first.ok and [r.stage for r in first.results] == FULL
    assert set(_statuses(first).values()) == {"succeeded"}

    metrics = _metrics(first)
    assert (metrics["n_questions"], metrics["n_answerable"], metrics["n_unanswerable"]) == (4, 3, 1)
    assert metrics["unreachable_evidence"] == 0
    # Each question names its topic with the note's own words, so BM25 must rank it first.
    assert metrics["retrieve"]["hit@1"] == 1.0 and metrics["retrieve"]["mrr"] == 1.0
    assert metrics["rerank"]["hit@1"] == 1.0
    assert metrics["answer"]["answered_rate"] == 1.0
    assert metrics["answer"]["citation_recall"] == 1.0

    chunks = {c.chunk_id: c for c in read_chunks(first.result("chunk").artifact.file(CHUNKS_FILE))}
    answers = {
        a.query_id: a for a in read_answers(first.result("generate").artifact.file(ANSWERS_FILE))
    }
    q1 = answers["q1"]
    assert "매개변수 b가 이 정규화의 세기를 정한다." in q1.answer and not q1.abstained
    assert chunks[q1.citations[0].chunk_id].source_path == "bm25.md"
    assert "BM25에서 문서 길이 정규화의 세기를 정하는 매개변수는?" in q1.prompt

    second = run_experiment(lab, cfg)
    assert second.ok and set(_statuses(second).values()) == {"reused"}
    assert [r.key for r in second.results] == [r.key for r in first.results]

    latest = lab.registry.latest_metrics("mini")
    assert latest is not None and latest["run_id"] == second.result("evaluate").run_id
    assert latest["metrics"]["retrieve"]["hit@1"] == 1.0
    assert latest["metrics"]["data"]["n_questions"] == 4.0
    lab.close()


def test_changed_setting_recomputes_only_that_stage_and_later_ones(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    path = mini.experiment()
    run_experiment(lab, load_experiment(path))

    mini.edit(path, 'kind = "none"\ntop_n = 3', 'kind = "lexical"\ntop_n = 2')
    changed = run_experiment(lab, load_experiment(path))
    assert _statuses(changed) == {
        "parse": "reused",
        "chunk": "reused",
        "embed": "reused",
        "index": "reused",
        "retrieve": "reused",
        "rerank": "succeeded",
        "generate": "succeeded",
        "evaluate": "succeeded",
    }
    # Same name, different settings: a second version of the experiment is on record.
    assert lab.registry.list_experiments()[0]["versions"] == 2

    mini.edit(path, "max_chars = 200", "max_chars = 120")
    rechunked = run_experiment(lab, load_experiment(path))
    assert _statuses(rechunked)["parse"] == "reused"
    assert all(s == "succeeded" for stage, s in _statuses(rechunked).items() if stage != "parse")
    lab.close()


def test_changed_corpus_file_recomputes_from_parse(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    before = experiment_fingerprint(cfg)
    run_experiment(lab, cfg)
    mini.edit(mini.experiments_dir / "corpus" / "chunking.md", "점수가 흐려진다", "점수가 묽어진다")
    assert experiment_fingerprint(cfg) != before
    again = run_experiment(lab, cfg)
    assert again.ok and set(_statuses(again).values()) == {"succeeded"}

    (mini.experiments_dir / "corpus" / "new.md").write_text("# 새 노트\n\n내용이다.\n", "utf-8")
    added = run_experiment(lab, cfg)
    assert _statuses(added)["parse"] == "succeeded"
    assert added.result("parse").stats["n_documents"] == 4
    lab.close()


def test_failed_stage_keeps_earlier_outputs_and_only_it_reruns(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    broken = copy.deepcopy(QA)
    broken[1]["evidence"][0]["quote"] = "이 문장은 자료 어디에도 없다."
    mini.write_qa(broken)

    failed = run_experiment(lab, cfg)
    assert not failed.ok and failed.failure is not None
    assert failed.failure.stage == "evaluate"
    assert "q2" in str(failed.failure.cause) and "chunking.md" in str(failed.failure.cause)
    assert [r.stage for r in failed.results] == FULL[:-1]  # evaluate produced no result
    row = lab.registry.get_run(failed.failure.run_id)
    assert row is not None and row["status"] == "failed" and row["artifact_dir"] is None
    assert "이 문장은 자료 어디에도 없다." in row["error_message"]
    assert lab.registry.latest_metrics("mini") is None

    mini.write_qa(QA)  # same questions as before, so retrieval is still valid
    fixed = run_experiment(lab, cfg)
    assert fixed.ok
    assert _statuses(fixed) == {**dict.fromkeys(FULL[:-1], "reused"), "evaluate": "succeeded"}
    lab.close()


def test_changed_question_text_reruns_retrieval(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run_experiment(lab, cfg)
    reworded = copy.deepcopy(QA)
    reworded[2]["query"] = "찾아야 할 근거 중 실제로 찾은 비율을 뭐라고 하나?"
    mini.write_qa(reworded)
    again = run_experiment(lab, cfg)
    assert _statuses(again)["index"] == "reused" and _statuses(again)["retrieve"] == "succeeded"

    regold = copy.deepcopy(reworded)
    regold[2]["answer"] = "재현율"
    mini.write_qa(regold)  # only the gold answer changed: retrieval stays, evaluation reruns
    third = run_experiment(lab, cfg)
    assert _statuses(third)["retrieve"] == "reused" and _statuses(third)["evaluate"] == "succeeded"
    lab.close()


def test_until_and_force_from(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    partial = run_experiment(lab, cfg, until="chunk")
    assert [r.stage for r in partial.results] == ["parse", "chunk"]

    full = run_experiment(lab, cfg)
    assert _statuses(full)["chunk"] == "reused" and _statuses(full)["embed"] == "succeeded"

    forced = run_experiment(lab, cfg, force_from="retrieve")
    assert _statuses(forced) == {
        **dict.fromkeys(["parse", "chunk", "embed", "index"], "reused"),
        **dict.fromkeys(["retrieve", "rerank", "generate", "evaluate"], "succeeded"),
    }
    # Same settings and same files up to retrieve, so the same keys. The new retrieve output
    # holds new timings, and what is computed from it is stored under new keys.
    assert [r.key for r in forced.results][:5] == [r.key for r in full.results][:5]
    assert forced.result("evaluate").key != full.result("evaluate").key
    with pytest.raises(ConfigError):
        run_experiment(lab, cfg, until="deploy")
    lab.close()


def test_indexing_needs_no_evaluation_file_but_retrieval_does(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    path = mini.experiment(body=EXPERIMENT.replace('[eval]\npath = "qa.jsonl"\n', ""))
    cfg = load_experiment(path)
    assert cfg.eval_path is None
    assert run_experiment(lab, cfg, until="index").ok
    with pytest.raises(ConfigError, match=r"\[eval\] path is required"):
        run_experiment(lab, cfg)
    lab.close()


def test_generation_can_be_turned_off(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    path = mini.experiment(body=EXPERIMENT.replace('kind = "extractive"', 'kind = "none"'))
    run = run_experiment(lab, load_experiment(path))
    assert run.ok and run.skipped == ["generate"] and run.result("generate") is None
    metrics = _metrics(run)
    assert "answer" not in metrics and metrics["retrieve"]["hit@1"] == 1.0
    lab.close()


def test_two_retrievers_fused_and_reranked_with_mmr(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    body = EXPERIMENT.replace(
        "[retrieve]",
        '[[retriever]]\nname = "lsa"\nweight = 0.5\n[retriever.embed]\nkind = "lsa"\ndim = 3\n\n'
        "[retrieve]",
    ).replace('kind = "none"\ntop_n = 3', 'kind = "mmr"\ntop_n = 3\nlambda = 0.5')
    run = run_experiment(lab, load_experiment(mini.experiment(body=body)))
    assert run.ok
    labels = [(r.stage, r.label) for r in run.results]
    assert ("embed", "bm25") in labels and ("embed", "lsa") in labels and ("index", "lsa") in labels
    plan = build_plan(load_experiment(mini.experiments_dir / "mini.toml"))
    assert plan.rerank_leg == "bm25"  # "" in the file means the first retriever
    assert plan.retrieve["weights"] == {"bm25": 1.0, "lsa": 0.5}
    assert _metrics(run)["retrieve"]["hit@3"] == 1.0
    lab.close()


def test_unknown_rerank_leg_and_bad_stage_setting_fail_before_anything_runs(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    body = EXPERIMENT.replace('kind = "none"\ntop_n = 3', 'kind = "mmr"\nleg = "dense"')
    with pytest.raises(ConfigError, match="not a retriever name"):
        run_experiment(lab, load_experiment(mini.experiment(body=body)))
    typo = EXPERIMENT.replace("max_chars = 200", "max_char = 200")
    with pytest.raises(ConfigError):
        run_experiment(lab, load_experiment(mini.experiment(body=typo)))
    assert lab.registry.list_runs() == []
    lab.close()


def test_empty_corpus_is_an_error(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    body = EXPERIMENT.replace('include = ["**/*.md"]', 'include = ["**/*.rst"]')
    with pytest.raises(DataError, match="no readable source files"):
        run_experiment(lab, load_experiment(mini.experiment(body=body)))
    lab.close()


# -- single questions ----------------------------------------------------------------------------


def test_ask_needs_a_stored_index_and_then_shows_its_evidence(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    with pytest.raises(DataError, match="run the experiment"):
        QuerySession(lab, cfg)
    assert lab.registry.list_runs() == []  # asking never builds anything

    run_experiment(lab, cfg, until="index")
    session = QuerySession(lab, cfg)
    trace = session.ask("k1 매개변수는 무엇을 늦추는가?")
    top = trace["reranked"][0]
    assert top["rank"] == 1 and top["source_path"] == "bm25.md"
    assert top["heading_path"] == ["BM25", "포화"]
    assert "k1" in top["text"] and "legs" in top["detail"]
    # A sparse index returns only chunks that share a term with the question.
    assert [h["source_path"] for h in trace["retrieved"]] == ["bm25.md", "bm25.md"]
    assert len(trace["reranked"]) == 2
    none = session.ask("xqzv wkjp", log=False)  # no known word at all
    assert none["retrieved"] == [] and none["answer"]["abstained"]
    answer = trace["answer"]
    assert "매개변수 k1은" in answer["text"] and not answer["abstained"]
    assert answer["citations"][0]["source_path"] == "bm25.md"
    assert "k1 매개변수는 무엇을 늦추는가?" in answer["prompt"]
    assert set(trace["artifacts"]) == {"parse", "chunk", "embed:bm25", "index:bm25"}

    logged = lab.registry.list_queries()
    assert logged[0]["id"] == trace["query_log_id"] and logged[0]["experiment"] == "mini"
    assert logged[0]["trace"]["query"] == "k1 매개변수는 무엇을 늦추는가?"

    wide = session.ask("청크 겹침", top_k=30, log=False)
    assert "query_log_id" not in wide and len(lab.registry.list_queries()) == 1
    assert 1 <= len(wide["retrieved"]) <= 30
    with pytest.raises(DataError):
        session.ask("   ")
    with pytest.raises(DataError):
        session.ask("청크", top_k=0)
    lab.close()


def test_ask_refuses_a_stale_index_after_the_corpus_changed(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run_experiment(lab, cfg, until="index")
    mini.edit(mini.experiments_dir / "corpus" / "bm25.md", "점수를 낮춘다", "점수를 깎는다")
    with pytest.raises(DataError, match="no stored output for parse"):
        QuerySession(lab, cfg)
    lab.close()


# -- the experiments shipped in examples/ --------------------------------------------------------


def _shipped() -> list[Path]:
    return sorted(default_experiments_dir().glob("*.toml"))


def test_every_shipped_experiment_file_is_valid() -> None:
    files = _shipped()
    assert len(files) >= 9
    for path in files:
        plan = build_plan(load_experiment(path))
        assert set(plan.summary()) >= {"parse", "chunk", "retrievers", "retrieve", "rerank"}
    optional = sorted((default_experiments_dir() / "optional").glob("*.toml"))
    assert optional, "the optional Ollama example is missing"
    for path in optional:
        build_plan(load_experiment(path))  # valid settings; it is not run here (needs a server)


def test_shipped_bm25_experiment_runs_and_finds_most_gold_passages(tmp_path: Path) -> None:
    """The example corpus and its 42 questions through every stage. The floor guards against a
    regression that would leave the pipeline 'green' while retrieval is broken."""
    lab = Lab(tmp_path / "var")
    run = run_experiment(lab, load_experiment(default_experiments_dir() / "bm25.toml"))
    assert run.ok, run.failure
    metrics = _metrics(run)
    assert (metrics["n_questions"], metrics["n_answerable"], metrics["n_unanswerable"]) == (
        42,
        34,
        8,
    )
    assert metrics["unreachable_evidence"] == 0
    assert metrics["retrieve"]["hit@5"] >= 0.75
    assert metrics["retrieve"]["mrr"] >= 0.6
    assert 0.0 <= metrics["retrieve"]["precision@5"] <= metrics["retrieve"]["hit@5"] <= 1.0
    assert metrics["answer"]["groundedness"] >= 0.95  # extractive answers quote their sources
    assert STAGES == tuple(FULL)
    lab.close()

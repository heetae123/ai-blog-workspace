"""Runs an experiment stage by stage, and answers single questions from stored outputs.

Order: parse -> chunk -> (embed -> index) per retriever -> retrieve -> rerank -> generate ->
evaluate. Every stage goes through ``Lab.run_stage``, so outputs whose settings and inputs did not
change are reused, and a failure stops the run while earlier outputs stay valid.
"""

from __future__ import annotations

import fnmatch
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from time import perf_counter
from typing import Any

from .core.artifacts import ArtifactRef
from .core.config import ExperimentConfig
from .core.errors import ConfigError, DataError, StageFailed
from .core.hashing import digest, file_sha256
from .core.models import (
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    METRICS_FILE,
    Chunk,
    EvalItem,
    Hit,
    load_eval_items,
    read_chunks,
    read_documents,
)
from .core.protocols import Embedding, Generator
from .core.stage import Lab, StageResult
from .stages import chunk, embed, evaluate, generate, index, parse, rerank, retrieve

STAGES = ("parse", "chunk", "embed", "index", "retrieve", "rerank", "generate", "evaluate")


@dataclass
class PipelineRun:
    experiment: str
    experiment_id: int
    results: list[StageResult] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)  # stages turned off by settings
    failure: StageFailed | None = None

    @property
    def ok(self) -> bool:
        return self.failure is None

    def result(self, stage: str, label: str = "") -> StageResult | None:
        for r in self.results:
            if r.stage == stage and r.label == label:
                return r
        return None


@dataclass(frozen=True)
class Plan:
    """Normalized settings of every stage, ready to hash. Building a plan validates the whole
    experiment before anything runs."""

    cfg: ExperimentConfig
    parse: dict[str, Any]
    chunk: dict[str, Any]
    embed: dict[str, dict[str, Any]]  # by retriever name
    index: dict[str, dict[str, Any]]
    retrieve: dict[str, Any]
    rerank: dict[str, Any]
    generate: dict[str, Any]
    evaluate: dict[str, Any]
    rerank_leg: str | None  # retriever whose vectors the reranker needs, if any

    def summary(self) -> dict[str, Any]:
        """Everything that identifies this version of the experiment (no machine paths)."""
        return {
            "name": self.cfg.name,
            "corpus": {"include": list(self.cfg.include), "exclude": list(self.cfg.exclude)},
            "parse": self.parse,
            "chunk": self.chunk,
            "retrievers": [
                {"name": r.name, "embed": self.embed[r.name], "index": self.index[r.name]}
                for r in self.cfg.retrievers
            ],
            "retrieve": self.retrieve,
            "rerank": self.rerank,
            "generate": self.generate,
            "evaluate": self.evaluate,
        }


def build_plan(cfg: ExperimentConfig) -> Plan:
    legs = [r.name for r in cfg.retrievers]
    retrieve_cfg = retrieve.normalize_config(cfg.retrieve)
    retrieve_cfg["legs"] = legs
    retrieve_cfg["weights"] = {r.name: r.weight for r in cfg.retrievers}
    rerank_cfg = rerank.normalize_config(cfg.rerank)
    rerank_leg = rerank.vector_leg(rerank_cfg)
    if rerank_leg == "":
        rerank_leg = legs[0]
        rerank_cfg["leg"] = rerank_leg
    if rerank_leg is not None and rerank_leg not in legs:
        raise ConfigError(
            f"{cfg.path.name}: [rerank] leg {rerank_leg!r} is not a retriever name ({legs})"
        )
    return Plan(
        cfg=cfg,
        parse=parse.normalize_config(cfg.parse),
        chunk=chunk.normalize_config(cfg.chunk),
        embed={r.name: embed.normalize_config(r.embed) for r in cfg.retrievers},
        index={r.name: index.normalize_config(r.index) for r in cfg.retrievers},
        retrieve=retrieve_cfg,
        rerank=rerank_cfg,
        generate=generate.normalize_config(cfg.generate),
        evaluate=evaluate.normalize_config(cfg.evaluate),
        rerank_leg=rerank_leg,
    )


#: Content digests remembered by a caller that scans the same folder again and again:
#: path -> (size, modification time in ns, sha256).
KnownDigests = dict[Path, tuple[int, int, str]]


def scan_sources(cfg: ExperimentConfig, known: KnownDigests | None = None) -> list[dict[str, Any]]:
    """Files of the corpus folder that match include/exclude and that the parser can read, with
    content digests. The list is part of the parse settings, so any changed, added or removed
    file changes the parse key.

    With ``known``, a file whose size and modification time are unchanged since the last scan is
    not read again. Runs never pass it: a run always reads every file."""
    sources: list[dict[str, Any]] = []
    for p in sorted(cfg.corpus_dir.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(cfg.corpus_dir).as_posix()
        if not _matches(rel, cfg.include) or _matches(rel, cfg.exclude):
            continue
        if p.suffix.lower() not in parse.SUPPORTED_SUFFIXES:
            continue
        stat = p.stat()
        seen = known.get(p) if known is not None else None
        if seen is not None and seen[:2] == (stat.st_size, stat.st_mtime_ns):
            sha = seen[2]
        else:
            sha = file_sha256(p)
            if known is not None:
                known[p] = (stat.st_size, stat.st_mtime_ns, sha)
        sources.append({"path": rel, "sha256": sha, "bytes": stat.st_size})
    if not sources:
        raise DataError(
            f"no readable source files in {cfg.corpus_dir} "
            f"(include={list(cfg.include)}, supported={sorted(parse.SUPPORTED_SUFFIXES)})"
        )
    return sources


def _matches(rel: str, patterns: Iterable[str]) -> bool:
    for pattern in patterns:
        if fnmatch.fnmatchcase(rel, pattern):
            return True
        # "**/*.md" should also match files directly in the corpus folder.
        if pattern.startswith("**/") and fnmatch.fnmatchcase(rel, pattern[3:]):
            return True
    return False


def run_experiment(
    lab: Lab,
    cfg: ExperimentConfig,
    *,
    until: str | None = None,
    force_from: str | None = None,
) -> PipelineRun:
    """Run stages in order up to ``until`` (inclusive; default: all).

    ``force_from`` recomputes that stage and every later one even when outputs are stored.
    A stage failure ends the run; it is reported in ``PipelineRun.failure`` and kept in the
    registry, and outputs of the stages before it stay reusable.
    """
    for name, value in (("until", until), ("force_from", force_from)):
        if value is not None and value not in STAGES:
            raise ConfigError(f"{name} must be one of {list(STAGES)}, got {value!r}")
    plan = build_plan(cfg)
    last = STAGES.index(until) if until else len(STAGES) - 1
    force_at = STAGES.index(force_from) if force_from else len(STAGES)

    def wanted(stage: str) -> bool:
        return STAGES.index(stage) <= last

    def forced(stage: str) -> bool:
        return STAGES.index(stage) >= force_at

    sources = scan_sources(cfg)
    items: list[EvalItem] | None = None
    if wanted("retrieve"):
        if cfg.eval_path is None:
            raise ConfigError(
                f"{cfg.path.name}: [eval] path is required to run 'retrieve' and later stages"
            )
        items = load_eval_items(cfg.eval_path)

    experiment_id = lab.registry.upsert_experiment(cfg.name, plan.summary(), digest(plan.summary()))
    run = PipelineRun(cfg.name, experiment_id)

    def step(
        stage: str,
        module: Any,
        config: dict[str, Any],
        inputs: dict[str, ArtifactRef],
        *,
        params: dict[str, Any] | None = None,
        label: str = "",
    ) -> ArtifactRef:
        result = lab.run_stage(
            stage=stage,
            version=module.VERSION,
            config=config,
            inputs=inputs,
            fn=module.run,
            params=params,
            experiment_id=experiment_id,
            label=label,
            force=forced(stage),
        )
        run.results.append(result)
        return result.artifact

    try:
        documents = step(
            "parse",
            parse,
            {**plan.parse, "sources": sources},
            {},
            params={"corpus_dir": str(cfg.corpus_dir)},
        )
        if not wanted("chunk"):
            return run
        chunks = step("chunk", chunk, plan.chunk, {"documents": documents})
        if not wanted("embed"):
            return run
        embeddings: dict[str, ArtifactRef] = {}
        for r in cfg.retrievers:
            embeddings[r.name] = step(
                "embed", embed, plan.embed[r.name], {"chunks": chunks}, label=r.name
            )
        if not wanted("index"):
            return run
        indexes: dict[str, ArtifactRef] = {}
        for r in cfg.retrievers:
            indexes[r.name] = step(
                "index", index, plan.index[r.name], {"embedding": embeddings[r.name]}, label=r.name
            )
        if not wanted("retrieve"):
            return run
        assert items is not None
        queries = [{"id": it.id, "query": it.query} for it in items]
        retrieve_inputs: dict[str, ArtifactRef] = {}
        for r in cfg.retrievers:
            retrieve_inputs[f"embedding:{r.name}"] = embeddings[r.name]
            retrieve_inputs[f"index:{r.name}"] = indexes[r.name]
        retrieval = step(
            "retrieve",
            retrieve,
            {**plan.retrieve, "queries_sha256": digest(queries)},
            retrieve_inputs,
            params={"queries": queries},
        )
        if not wanted("rerank"):
            return run
        rerank_inputs = {"retrieval": retrieval, "chunks": chunks}
        if plan.rerank_leg is not None:
            rerank_inputs["embedding"] = embeddings[plan.rerank_leg]
        ranking = step("rerank", rerank, plan.rerank, rerank_inputs)
        if not wanted("generate"):
            return run
        answers: ArtifactRef | None = None
        if generate.enabled(plan.generate):
            answers = step(
                "generate",
                generate,
                plan.generate,
                {"ranking": ranking, "chunks": chunks, "documents": documents},
            )
        else:
            run.skipped.append("generate")
        if not wanted("evaluate"):
            return run
        evaluate_inputs = {
            "documents": documents,
            "chunks": chunks,
            "retrieval": retrieval,
            "ranking": ranking,
        }
        if answers is not None:
            evaluate_inputs["answers"] = answers
        eval_items = [it.to_dict() for it in items]
        evaluation = step(
            "evaluate",
            evaluate,
            {
                **plan.evaluate,
                "eval_sha256": digest(eval_items),
                # Recorded so that `compare` can tell when two experiments read different files.
                "corpus_sha256": digest(sources),
                # Length of each ranked list: a metric "@k" beyond it would only repeat "@depth".
                "depths": {
                    "retrieve": plan.retrieve["top_k"],
                    "rerank": min(plan.rerank["top_n"], plan.retrieve["top_k"]),
                },
            },
            evaluate_inputs,
            params={"items": eval_items},
        )
        eval_result = run.results[-1]
        lab.registry.record_metrics(
            eval_result.run_id, experiment_id, evaluate.metric_rows(evaluation.file(METRICS_FILE))
        )
    except StageFailed as failure:
        run.failure = failure
    return run


# -- single questions ----------------------------------------------------------------------------


class Session:
    """The pieces of some texts with their index: finds those for a question and answers from
    them. Nothing here reads a file: :class:`QuerySession` fills one from the stored outputs of
    an experiment, :mod:`aibw_rag.workspace` one from texts it only holds in memory."""

    def __init__(
        self,
        experiment: str,
        chunks: Iterable[Chunk],
        legs: Sequence[retrieve.Leg],
        *,
        retrieve_cfg: Mapping[str, Any],
        rerank_cfg: Mapping[str, Any],
        generator: Generator | None = None,
        embedding: Embedding | None = None,
        artifacts: Mapping[str, str] | None = None,
    ) -> None:
        self.experiment = experiment
        self.artifacts = dict(artifacts or {})
        self._chunks = {c.chunk_id: c for c in chunks}
        self._legs = list(legs)
        self._retrieve_cfg = dict(retrieve_cfg)
        self._rerank_cfg = dict(rerank_cfg)
        self._generator = generator
        self._embedding = embedding  # what the reranker needs, if it needs vectors

    @property
    def chunks(self) -> Mapping[str, Chunk]:
        """Every chunk by id, in corpus order."""
        return self._chunks

    @property
    def legs(self) -> Sequence[retrieve.Leg]:
        return self._legs

    def ask(self, query: str, *, top_k: int | None = None, answer: bool = True) -> dict[str, Any]:
        """Retrieve, rerank and generate for one question. The returned trace shows every chunk
        with its scores and source, the prompt, the answer and its citations. Without ``answer``
        it ends with the chunks found."""
        query = query.strip()
        if not query:
            raise DataError("the question is empty")
        retrieve_cfg = dict(self._retrieve_cfg)
        if top_k is not None:
            if top_k < 1:
                raise DataError("top_k must be at least 1")
            retrieve_cfg["top_k"] = top_k
            retrieve_cfg["candidate_k"] = max(retrieve_cfg["candidate_k"], top_k)
        timing: dict[str, float] = {}

        hits, retrieve_timing = retrieve.search(query, self._legs, retrieve_cfg)
        timing.update({f"retrieve.{k}": v for k, v in retrieve_timing.items()})

        started = perf_counter()
        ranked = rerank.rerank(query, hits, self._chunks, self._rerank_cfg, self._embedding)
        timing["rerank"] = (perf_counter() - started) * 1000

        trace: dict[str, Any] = {
            "experiment": self.experiment,
            "query": query,
            "artifacts": self.artifacts,
            "retrieved": [self._describe(h) for h in hits],
            "reranked": [self._describe(h) for h in ranked],
            "answer": None,
            "timing_ms": timing,
        }
        if answer and self._generator is not None:
            started = perf_counter()
            trace["answer"] = self.answer_from(query, [self._chunks[h.chunk_id] for h in ranked])
            timing["generate"] = (perf_counter() - started) * 1000
        return trace

    def answer_from(self, query: str, chunks: Sequence[Chunk]) -> dict[str, Any] | None:
        """The ``answer`` of :meth:`ask`, from these chunks and no other one."""
        if self._generator is None:
            return None
        generation = self._generator.generate(query, chunks)
        return {
            "text": generation.answer,
            "abstained": generation.abstained,
            "citations": [
                {
                    "marker": c.marker,
                    "chunk_id": c.chunk_id,
                    "source_path": self._chunks[c.chunk_id].source_path,
                    "heading_path": list(self._chunks[c.chunk_id].heading_path),
                }
                for c in generation.citations
            ],
            "prompt": generation.prompt,
            "generator": generation.info,
        }

    def _describe(self, hit: Hit) -> dict[str, Any]:
        c = self._chunks[hit.chunk_id]
        return {
            "rank": hit.rank,
            "score": hit.score,
            "chunk_id": hit.chunk_id,
            "source_path": c.source_path,
            "heading_path": list(c.heading_path),
            "start": c.start,
            "end": c.end,
            "text": c.text,
            "detail": hit.detail,
        }


class QuerySession(Session):
    """Answers questions against the stored index of an experiment.

    The index must already exist (``run_experiment(..., until="index")`` or a full run); opening
    a session never builds anything, so asking a question cannot silently trigger a long job.
    """

    def __init__(
        self, lab: Lab, cfg: ExperimentConfig, sources: list[dict[str, Any]] | None = None
    ) -> None:
        """``sources`` is the result of ``scan_sources(cfg)`` when the caller already has it."""
        self._lab = lab
        plan = build_plan(cfg)
        if sources is None:
            sources = scan_sources(cfg)
        documents = _need(
            cfg, lab.find("parse", parse.VERSION, {**plan.parse, "sources": sources}, {}), "parse"
        )
        chunks_ref = _need(
            cfg, lab.find("chunk", chunk.VERSION, plan.chunk, {"documents": documents}), "chunk"
        )
        legs: list[retrieve.Leg] = []
        embedding: Embedding | None = None
        artifacts: dict[str, str] = {"parse": documents.key, "chunk": chunks_ref.key}
        # Recorded before anything is read, so a replacement during loading is noticed afterwards.
        loaded = [(ref, ref.content_digest()) for ref in (documents, chunks_ref)]
        for r in cfg.retrievers:
            emb = _need(
                cfg,
                lab.find("embed", embed.VERSION, plan.embed[r.name], {"chunks": chunks_ref}),
                f"embed[{r.name}]",
            )
            idx = _need(
                cfg,
                lab.find("index", index.VERSION, plan.index[r.name], {"embedding": emb}),
                f"index[{r.name}]",
            )
            loaded += [(ref, ref.content_digest()) for ref in (emb, idx)]
            legs.append(retrieve.load_leg(r.name, emb.path, idx.path))
            artifacts[f"embed:{r.name}"] = emb.key
            artifacts[f"index:{r.name}"] = idx.key
            if plan.rerank_leg == r.name:
                embedding = embed.load_embedding(emb.path)
        chunks = list(read_chunks(chunks_ref.file(CHUNKS_FILE)))
        generator = (
            generate.make_generator(
                plan.generate,
                corpus=chunks,
                headings=generate.heading_titles(read_documents(documents.file(DOCUMENTS_FILE))),
            )
            if generate.enabled(plan.generate)
            else None
        )
        if isinstance(generator, generate.ExtractiveGenerator):
            generator.prepare()  # so that the first question does not wait for it
        super().__init__(
            cfg.name,
            chunks,
            legs,
            retrieve_cfg=plan.retrieve,
            rerank_cfg=plan.rerank,
            generator=generator,
            embedding=embedding,
            artifacts=artifacts,
        )
        self._loaded = loaded
        self._experiment_id = lab.registry.upsert_experiment(
            cfg.name, plan.summary(), digest(plan.summary())
        )

    def is_current(self) -> bool:
        """False once any output this session loaded was replaced or removed on disk (a forced
        re-run keeps the key but changes the files). A long-lived holder such as the API server
        must then open a new session instead of answering from what it has in memory."""
        try:
            return all(ref.content_digest() == content for ref, content in self._loaded)
        except Exception:  # unreadable or malformed in any way: not what was loaded
            return False

    def ask(
        self, query: str, *, top_k: int | None = None, answer: bool = True, log: bool = True
    ) -> dict[str, Any]:
        """As :meth:`Session.ask`; with ``log`` the question is kept in the run history."""
        trace = super().ask(query, top_k=top_k, answer=answer)
        if log:
            trace["query_log_id"] = self._lab.registry.log_query(
                self._experiment_id, str(trace["query"]), trace
            )
        return trace


def _need(cfg: ExperimentConfig, ref: ArtifactRef | None, what: str) -> ArtifactRef:
    if ref is None:
        raise DataError(
            f"experiment {cfg.name!r} has no stored output for {what} with the current "
            "settings and corpus; run the experiment (at least until 'index') first"
        )
    return ref


def default_data_dir(base: Path | None = None) -> Path:
    """``AIBW_RAG_DATA_DIR`` if set, else ``<rag project>/var``."""
    import os

    env = os.environ.get("AIBW_RAG_DATA_DIR")
    if env:
        return Path(env).resolve()
    return (base or Path(__file__).resolve().parent.parent) / "var"


def experiment_fingerprint(
    cfg: ExperimentConfig, sources: list[dict[str, Any]] | None = None
) -> str:
    """Digest of the experiment's settings and current corpus files. Two calls return the same
    value exactly when a ``QuerySession`` would load the same stored outputs."""
    if sources is None:
        sources = scan_sources(cfg)
    return digest({"plan": build_plan(cfg).summary(), "sources": sources})


def default_experiments_dir() -> Path:
    """``AIBW_RAG_EXPERIMENTS_DIR`` if set, else ``<rag project>/examples/experiments``."""
    import os

    env = os.environ.get("AIBW_RAG_EXPERIMENTS_DIR")
    if env:
        return Path(env).resolve()
    return Path(__file__).resolve().parent.parent / "examples" / "experiments"

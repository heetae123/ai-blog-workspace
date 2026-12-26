"""Command line for the lab.

    aibw-rag experiments                    list experiment files
    aibw-rag run bm25 [--until chunk]       run stages (stored outputs are reused)
    aibw-rag ask bm25 "질문"                 answer one question and show the evidence
    aibw-rag runs / show ID / inspect ID    look at run history, errors and outputs
    aibw-rag compare bm25 lsa hybrid-rrf    metrics side by side
    aibw-rag verify ID                      re-hash a stored output
    aibw-rag serve                          HTTP API on 127.0.0.1

An experiment is named by its file path or by the file name without ``.toml`` inside the
experiments folder (``--experiments-dir`` / ``AIBW_RAG_EXPERIMENTS_DIR``).
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
import webbrowser
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from . import __version__
from .core.artifacts import ArtifactRef
from .core.config import NAME_RE, ExperimentConfig, load_experiment
from .core.errors import ConfigError, DataError, RagError
from .core.stage import Lab
from .pipeline import (
    STAGES,
    PipelineRun,
    QuerySession,
    default_data_dir,
    default_experiments_dir,
    run_experiment,
)

SCOPES = ("retrieve", "rerank", "answer", "latency", "data")
_HEADLINE_DEPTH = 5


def _headline(rows: Sequence[dict[str, Any]]) -> list[str]:
    """The few retrieval metrics shown by default: ``hit@1``, then hit, recall, coverage and nDCG
    at one depth, then ``mrr``. The depth is one that every row has, so no row shows blanks and
    rows are compared at the same depth: 5 if possible, else the deepest shared one below 5,
    else the shallowest shared one above."""
    filled = [set(r) for r in rows if r]
    if not filled:
        return []
    shared = set.intersection(*filled)
    depths = sorted(int(n[4:]) for n in shared if n.startswith("hit@") and n[4:].isdigit())
    deeper = [k for k in depths if k > 1]
    below = [k for k in deeper if k <= _HEADLINE_DEPTH]
    depth = below[-1] if below else (deeper[0] if deeper else None)
    names = ["hit@1"] if "hit@1" in shared else []
    if depth is not None:
        names += [f"{m}@{depth}" for m in ("hit", "recall", "coverage", "ndcg")]
    names.append("mrr")
    return [n for n in names if n in shared]


def main(argv: Sequence[str] | None = None) -> int:
    _use_utf8_output()
    parser = _build_parser()
    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir).resolve() if args.data_dir else default_data_dir()
    experiments_dir = (
        Path(args.experiments_dir).resolve() if args.experiments_dir else default_experiments_dir()
    )
    try:
        if args.command == "experiments":
            return _cmd_experiments(args, data_dir, experiments_dir)
        if args.command == "serve":
            return _cmd_serve(args, data_dir, experiments_dir)
        lab = Lab(data_dir)
        try:
            handler = {
                "run": _cmd_run,
                "ask": _cmd_ask,
                "runs": _cmd_runs,
                "show": _cmd_show,
                "inspect": _cmd_inspect,
                "compare": _cmd_compare,
                "verify": _cmd_verify,
                "clean": _cmd_clean,
            }[args.command]
            return handler(args, lab, experiments_dir)
        finally:
            lab.close()
    except RagError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


def _use_utf8_output() -> None:
    """Korean text must print on Windows consoles whose default code page cannot encode it."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="aibw-rag", description="Step-by-step RAG lab")
    parser.add_argument("--version", action="version", version=f"aibw-rag {__version__}")
    parser.add_argument("--data-dir", help="folder for outputs and run history (default: rag/var)")
    parser.add_argument("--experiments-dir", help="folder with experiment .toml files")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("experiments", help="list experiment files")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("run", help="run an experiment stage by stage")
    p.add_argument("experiment")
    p.add_argument("--until", choices=STAGES, help="stop after this stage")
    p.add_argument("--force-from", choices=STAGES, help="recompute this stage and every later one")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("ask", help="answer one question from a stored index")
    p.add_argument("experiment")
    p.add_argument("query")
    p.add_argument("--top-k", type=int)
    p.add_argument("--no-log", action="store_true", help="do not record the question")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("runs", help="run history, newest first")
    p.add_argument("--experiment")
    p.add_argument("--stage", choices=STAGES)
    p.add_argument("--status", choices=("running", "succeeded", "reused", "failed", "interrupted"))
    p.add_argument("--limit", type=int, default=30)
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("show", help="one run: settings, inputs, numbers, error")
    p.add_argument("run_id", type=int)
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("inspect", help="look into the output files of a run")
    p.add_argument("run_id", type=int)
    p.add_argument("--file", help="file name inside the output (default: list the files)")
    p.add_argument("--limit", type=int, default=5, help="lines to print")
    p.add_argument("--offset", type=int, default=0, help="lines to skip")

    p = sub.add_parser("compare", help="latest metrics of several experiments side by side")
    p.add_argument("experiments", nargs="*", help="experiment names (default: all with metrics)")
    p.add_argument("--scope", choices=SCOPES, default="retrieve")
    p.add_argument("--all", action="store_true", help="every metric instead of the headline ones")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("verify", help="re-hash the output files of a run")
    p.add_argument("run_id", type=int)

    p = sub.add_parser(
        "clean",
        help="clear leftovers of killed runs (run it only while no other run is in progress)",
    )
    p.add_argument("--older-than-hours", type=float, default=24.0)

    p = sub.add_parser("serve", help="HTTP API (local only)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8590)
    p.add_argument(
        "--no-open", action="store_true", help="do not open the lab screen in the browser"
    )
    return parser


# -- experiment files ----------------------------------------------------------------------------


def resolve_experiment(ref: str, experiments_dir: Path) -> ExperimentConfig:
    """``ref`` is a path to a .toml file or the name of one in the experiments folder."""
    path = Path(ref)
    if path.suffix == ".toml" or path.is_file():
        return load_experiment(path)
    if not NAME_RE.match(ref):
        raise ConfigError(f"{ref!r} is neither an experiment file nor a valid experiment name")
    return load_experiment(experiments_dir / f"{ref}.toml")


def list_experiment_files(experiments_dir: Path) -> list[dict[str, Any]]:
    """Every ``*.toml`` directly inside the folder, with its load error if it is invalid."""
    found: list[dict[str, Any]] = []
    if not experiments_dir.is_dir():
        return found
    for path in sorted(experiments_dir.glob("*.toml")):
        entry: dict[str, Any] = {"name": path.stem, "path": str(path), "valid": True}
        try:
            cfg = load_experiment(path)
            entry["description"] = cfg.description
            entry["retrievers"] = [r.name for r in cfg.retrievers]
        except RagError as exc:
            entry["valid"] = False
            entry["error"] = str(exc)
        found.append(entry)
    return found


# -- commands ------------------------------------------------------------------------------------


def _cmd_experiments(args: argparse.Namespace, data_dir: Path, experiments_dir: Path) -> int:
    entries = list_experiment_files(experiments_dir)
    if args.json:
        _print_json(entries)
        return 0
    if not entries:
        print(f"no experiment files in {experiments_dir}")
        return 0
    rows = [
        [
            e["name"],
            "ok" if e["valid"] else "INVALID",
            ",".join(e.get("retrievers", [])),
            e.get("description") or e.get("error", ""),
        ]
        for e in entries
    ]
    _print_table(["name", "file", "retrievers", "description"], rows)
    return 0


def _cmd_run(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    cfg = resolve_experiment(args.experiment, experiments_dir)
    run = run_experiment(lab, cfg, until=args.until, force_from=args.force_from)
    summary = describe_run(lab, run)
    if args.json:
        _print_json(summary)
        return 0 if run.ok else 1
    rows = [
        [
            s["stage"] + (f"[{s['label']}]" if s["label"] else ""),
            s["status"],
            str(s["run_id"]),
            s["key"][:12],
            f"{s['duration_ms']:.0f} ms",
            _short_stats(s["stats"]),
        ]
        for s in summary["stages"]
    ]
    print(f"experiment: {run.experiment}")
    _print_table(["stage", "status", "run", "key", "time", "numbers"], rows)
    for stage in summary["skipped"]:
        print(f"{stage}: turned off by the settings")
    if summary["failure"]:
        f = summary["failure"]
        print(f"\nFAILED at {f['stage']} (run {f['run_id']}): {f['error']}", file=sys.stderr)
        print(f"earlier outputs are kept; details: aibw-rag show {f['run_id']}", file=sys.stderr)
        return 1
    if summary["metrics"]:
        print()
        _print_metrics(summary["metrics"])
    return 0


def describe_run(lab: Lab, run: PipelineRun) -> dict[str, Any]:
    """JSON-ready summary of a pipeline run (also used by the HTTP API)."""
    failure = None
    if run.failure is not None:
        failure = {
            "stage": run.failure.stage,
            "label": run.failure.label,
            "run_id": run.failure.run_id,
            "error": f"{type(run.failure.cause).__name__}: {run.failure.cause}",
        }
    metrics = None
    if run.ok and run.result("evaluate") is not None:
        latest = lab.registry.latest_metrics(run.experiment)
        metrics = latest["metrics"] if latest else None
    return {
        "experiment": run.experiment,
        "ok": run.ok,
        "stages": [
            {
                "stage": r.stage,
                "label": r.label,
                "status": r.status,
                "run_id": r.run_id,
                "key": r.key,
                "duration_ms": r.duration_ms,
                "stats": r.stats,
            }
            for r in run.results
        ],
        "skipped": run.skipped,
        "failure": failure,
        "metrics": metrics,
    }


def _cmd_ask(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    cfg = resolve_experiment(args.experiment, experiments_dir)
    trace = QuerySession(lab, cfg).ask(args.query, top_k=args.top_k, log=not args.no_log)
    if args.json:
        _print_json(trace)
        return 0
    print(f"question: {trace['query']}")
    answer = trace["answer"]
    if answer is not None:
        print(f"\nanswer ({answer['generator'].get('kind')}):")
        print(f"  {answer['text']}")
        for c in answer["citations"]:
            where = " > ".join([c["source_path"], *c["heading_path"]])
            print(f"  [{c['marker']}] {where}")
    print("\nevidence after reranking:")
    for h in trace["reranked"]:
        where = " > ".join([h["source_path"], *h["heading_path"]])
        prev = h["detail"].get("prev_rank")
        moved = f" (was #{prev})" if prev is not None and prev != h["rank"] else ""
        print(f"  #{h['rank']}{moved} score={h['score']:.4f}  {where}")
        print(f"      {_one_line(h['text'], 150)}")
    total = sum(v for k, v in trace["timing_ms"].items() if k.endswith("total") or "." not in k)
    print(f"\ntime: {total:.1f} ms   (full trace: --json)")
    return 0


def _cmd_runs(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    runs = lab.registry.list_runs(
        experiment=args.experiment, stage=args.stage, status=args.status, limit=args.limit
    )
    if args.json:
        _print_json(runs)
        return 0
    if not runs:
        print("no runs recorded")
        return 0
    rows = [
        [
            str(r["id"]),
            r["experiment"] or "-",
            r["stage"] + (f"[{r['label']}]" if r["label"] else ""),
            r["status"],
            r["key"][:12],
            f"{r['duration_ms']:.0f} ms" if r["duration_ms"] is not None else "-",
            (r["started_at"] or "")[:19],
            _one_line(r["error_message"] or "", 60),
        ]
        for r in runs
    ]
    _print_table(
        ["run", "experiment", "stage", "status", "key", "time", "started (UTC)", "error"], rows
    )
    return 0


def _cmd_show(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    run = _get_run(lab, args.run_id)
    if args.json:
        _print_json(run)
        return 0
    for key in ("id", "experiment", "stage", "label", "status", "key", "code_version"):
        print(f"{key:13} {run.get(key)}")
    print(f"{'started':13} {run['started_at']}")
    print(f"{'finished':13} {run['finished_at']}")
    print(f"{'duration_ms':13} {run['duration_ms']}")
    print(f"{'artifact_dir':13} {run['artifact_dir']}")
    print("settings:")
    print(_indent(json.dumps(run["config"], ensure_ascii=False, indent=2)))
    print("inputs:")
    print(_indent(json.dumps(run["inputs"], ensure_ascii=False, indent=2)))
    print("numbers:")
    print(_indent(json.dumps(run["stats"], ensure_ascii=False, indent=2)))
    if run["status"] == "failed":
        print(f"error: {run['error_type']}: {run['error_message']}")
        print(_indent(run["traceback"] or ""))
    return 0


def _cmd_inspect(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    run = _get_run(lab, args.run_id)
    ref = _artifact_of(lab, run)
    files = ref.manifest()["files"]
    if not args.file:
        _print_table(
            ["file", "bytes", "sha256"],
            [[f["name"], str(f["bytes"]), f["sha256"][:16]] for f in files],
        )
        return 0
    lines = preview_file(ref, args.file, offset=args.offset, limit=args.limit)
    for line in lines["lines"]:
        print(line)
    if lines["binary"]:
        print(f"{args.file} is a binary file ({lines['bytes']} bytes); nothing to print")
    return 0


def preview_file(ref: ArtifactRef, name: str, *, offset: int, limit: int) -> dict[str, Any]:
    """Lines of a text file that belongs to the artifact. Only names listed in the manifest are
    readable, so a name can never point outside the output folder."""
    entries = {f["name"]: f for f in ref.manifest()["files"]}
    if name not in entries:
        raise DataError(f"the output has no file {name!r}; files: {sorted(entries)}")
    path = ref.path / name
    if path.suffix not in (".jsonl", ".json", ".txt"):
        return {"file": name, "binary": True, "bytes": entries[name]["bytes"], "lines": []}
    offset, limit = max(0, offset), max(1, min(limit, 1000))
    lines: list[str] = []
    with path.open("r", encoding="utf-8") as f:
        for number, line in enumerate(f):
            if number < offset:
                continue
            if len(lines) >= limit:
                break
            lines.append(line.rstrip("\n"))
    return {"file": name, "binary": False, "bytes": entries[name]["bytes"], "lines": lines}


def _cmd_compare(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    table = compare(lab, list(args.experiments))
    if args.json:
        _print_json(table)
        return 0
    if not table["experiments"]:
        print("no evaluated experiments; run one through 'evaluate' first")
        return 0
    for warning in table["warnings"]:
        print(f"WARNING: {warning}")
    names = _metric_names(table, args.scope, everything=args.all)
    if not names:
        print(f"no '{args.scope}' metrics recorded")
        return 0
    rows = []
    for e in table["experiments"]:
        values = e["metrics"].get(args.scope, {})
        rows.append([e["experiment"], *[_fmt(values.get(n)) for n in names]])
    print(f"scope: {args.scope}")
    _print_table(["experiment", *names], rows)
    for name in table["missing"]:
        print(f"{name}: no evaluation recorded")
    return 0


def compare(lab: Lab, names: list[str]) -> dict[str, Any]:
    """Latest evaluation of each named experiment (all evaluated experiments when empty)."""
    if not names:
        names = [e["name"] for e in lab.registry.list_experiments()]
        explicit = False
    else:
        explicit = True
    found, missing = [], []
    seen: dict[tuple[str, str, Any], tuple[list[str], set[str]]] = {}
    for name in names:
        latest = lab.registry.latest_metrics(name)
        if latest is None:
            if explicit:
                missing.append(name)
            continue
        row = lab.registry.get_run(latest["run_id"]) or {}
        settings = row.get("config") or {}
        latest["eval_sha256"] = settings.get("eval_sha256")
        latest["corpus_sha256"] = settings.get("corpus_sha256")
        latest["code_version"] = row.get("code_version")
        # The package version is not part of a cache key, the stage version is: a reused run
        # carries today's package version although nothing was recomputed.
        # That holds for every stage the evaluation was computed from, not only the last one.
        stale, versions = _chain(lab, row.get("inputs") or {}, seen)
        own = _stage_version(row.get("code_version"))
        latest["stage_versions"] = " ".join(sorted(versions | ({own} if own else set())))
        latest["stale"] = sorted(set(stale))
        found.append(latest)
    warnings = [
        f"{what} differ, so these numbers are not comparable: {groups}"
        for what, field in (
            ("question sets", "eval_sha256"),
            ("source files", "corpus_sha256"),
            ("stage code versions", "stage_versions"),
        )
        # An experiment with replaced inputs has its own warning below; its chain cannot be read.
        if (
            groups := _groups(
                [e for e in found if field != "stage_versions" or not e["stale"]], field
            )
        )
    ]
    warnings += [
        f"{e['experiment']}: its evaluation was computed from outputs that have since been "
        f"replaced or removed ({', '.join(e['stale'])}); run it again before comparing"
        for e in found
        if e["stale"]
    ]
    return {"experiments": found, "missing": missing, "warnings": warnings}


def _stage_version(code_version: Any) -> str:
    """``"0.1.0+parse.3"`` -> ``"parse.3"``; '' when nothing was recorded."""
    return str(code_version or "").rpartition("+")[2]


def _chain(
    lab: Lab, inputs: dict[str, Any], seen: dict[tuple[str, str, Any], tuple[list[str], set[str]]]
) -> tuple[list[str], set[str]]:
    """What a run was computed from, followed through the whole chain of recorded inputs (the
    evaluation read the ranking, which read the embedding, ...): the stages whose stored output
    no longer matches what was recorded, and the code version of every stage in the chain.

    A forced re-run replaces an output under the same key. Experiments that were not run again
    still hold an evaluation of the old files; this is how that is noticed. Only manifests are
    read (``verify`` re-hashes the files themselves). ``seen`` keeps the answer per output, as
    experiments share most of their chain.
    """
    replaced: list[str] = []
    versions: set[str] = set()
    for meta in inputs.values():
        if not isinstance(meta, dict):
            continue
        stage, key = meta.get("stage"), meta.get("key")
        if not isinstance(stage, str) or not isinstance(key, str):
            continue
        known = (stage, key, meta.get("content"))
        if known not in seen:
            ref = ArtifactRef(stage, key, lab.store.dir_for(stage, key))
            try:
                manifest = ref.manifest()
                if meta.get("content") not in (None, ref.content_digest()):
                    raise ValueError("replaced")
                below, found = _chain(lab, manifest.get("inputs") or {}, seen)
                own = _stage_version(manifest.get("code_version"))
                seen[known] = (below, found | ({own} if own else set()))
            except Exception:  # missing, unreadable, malformed or different: not what was read
                seen[known] = ([stage], set())
        replaced += seen[known][0]
        versions |= seen[known][1]
    return replaced, versions


def _groups(found: list[dict[str, Any]], field: str) -> str:
    """Experiments grouped by ``field`` when they do not all share one value, else ''."""
    by_value: dict[str, list[str]] = {}
    for entry in found:
        value = entry[field]
        by_value.setdefault("not recorded" if value is None else str(value), []).append(
            entry["experiment"]
        )
    if len(by_value) < 2:
        return ""
    # Digests are shortened for display only; grouping uses the whole value.
    short = field.endswith("sha256")
    return "; ".join(
        f"{', '.join(names)} ({value[:12] if short else value})"
        for value, names in by_value.items()
    )


def _metric_names(table: dict[str, Any], scope: str, *, everything: bool) -> list[str]:
    seen: dict[str, None] = {}
    for e in table["experiments"]:
        for name in e["metrics"].get(scope, {}):
            seen.setdefault(name)
    names = list(seen)
    if everything or scope not in ("retrieve", "rerank"):
        return names
    return _headline([e["metrics"].get(scope, {}) for e in table["experiments"]]) or names


def _cmd_verify(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    run = _get_run(lab, args.run_id)
    if not run["artifact_dir"]:
        raise DataError(f"run {args.run_id} ({run['status']}) has no stored output")
    ref = ArtifactRef(run["stage"], run["key"], lab.data_dir / run["artifact_dir"])
    problems = lab.store.verify(ref)
    if problems:
        print(f"run {args.run_id}: output is DAMAGED")
        for p in problems:
            print(f"  - {p}")
        return 1
    print(f"run {args.run_id}: output intact ({run['artifact_dir']})")
    return 0


def _cmd_clean(args: argparse.Namespace, lab: Lab, experiments_dir: Path) -> int:
    counts = lab.store.sweep(max(0.0, args.older_than_hours) * 3600)
    print(
        f"removed {counts['removed']} leftover working folder(s), "
        f"restored {counts['restored']} output(s) whose replacement never arrived"
    )
    return 0


def _cmd_serve(args: argparse.Namespace, data_dir: Path, experiments_dir: Path) -> int:
    try:
        import uvicorn

        from .api import create_app
    except ImportError as exc:
        raise ConfigError(
            f"the HTTP API needs the 'api' extra: pip install 'aibw-rag[api]' ({exc})"
        ) from exc
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print(
            "warning: the API has no login; binding to a non-loopback address exposes it "
            "to the network",
            file=sys.stderr,
        )
    host = f"[{args.host}]" if ":" in args.host else args.host
    url = f"http://{host}:{args.port}/"
    occupant = _port_occupant(url, args.host, args.port)
    if occupant == "lab":
        # Started twice (the launcher pressed again after the tab was closed): show the screen
        # of the lab that is already running instead of failing on the port.
        print(f"the lab is already running: {url}")
        print("실험실이 이미 켜져 있습니다. 화면을 다시 엽니다.")
        if not args.no_open:
            _open_browser(url)
        return 0
    if occupant == "other":
        print(
            f"port {args.port} is used by another program; close it, or pick another port: "
            f"aibw-rag serve --port {args.port + 1}",
            file=sys.stderr,
        )
        print(
            f"다른 프로그램이 {args.port}번 포트를 쓰고 있어 실험실을 켤 수 없습니다. "
            "그 프로그램을 닫은 뒤 다시 실행해 주세요.",
            file=sys.stderr,
        )
        return 2
    print(f"lab screen: {url}  (stop with Ctrl+C)")
    if not args.no_open:
        # Shortly after the server is up; a failure to open a browser must not stop the server.
        opener = threading.Timer(1.0, _open_browser, [url])
        opener.daemon = True
        opener.start()
    uvicorn.run(create_app(data_dir, experiments_dir), host=args.host, port=args.port)
    return 0


def _port_occupant(url: str, host: str, port: int) -> str | None:
    """``"lab"`` when a lab already answers on the address, ``"other"`` when something else
    holds the port, ``None`` when it is free."""
    import socket
    import urllib.request

    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as probe:
        try:
            probe.bind((host, port))
            return None
        except OSError:
            pass

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args: Any, **kwargs: Any) -> None:
            return None  # an answer that points elsewhere is not the lab

    found: list[str] = []

    def ask() -> None:
        try:
            # A local address only; no proxy is asked.
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
            with opener.open(url + "health", timeout=2) as response:
                answer = json.loads(response.read(4096))
            if isinstance(answer, dict) and answer.get("app") == "aibw-rag":
                found.append("lab")
        except Exception:  # whatever holds the port does not speak like the lab
            pass

    # Whatever holds the port may answer with anything, or a byte at a time: wait a few seconds
    # in all, not per read.
    asking = threading.Thread(target=ask, daemon=True)
    asking.start()
    asking.join(4)
    return "lab" if found else "other"


def _open_browser(url: str) -> None:
    try:
        webbrowser.open(url)
    except Exception:  # no browser, headless machine: the printed address is enough
        pass


# -- small helpers -------------------------------------------------------------------------------


def _get_run(lab: Lab, run_id: int) -> dict[str, Any]:
    run = lab.registry.get_run(run_id)
    if run is None:
        raise DataError(f"run {run_id} does not exist")
    return run


def _artifact_of(lab: Lab, run: dict[str, Any]) -> ArtifactRef:
    if not run["artifact_dir"]:
        raise DataError(f"run {run['id']} ({run['status']}) has no stored output")
    ref = lab.store.find(run["stage"], run["key"])
    if ref is None:
        raise DataError(f"the output of run {run['id']} is no longer stored or is incomplete")
    return ref


def _print_metrics(metrics: dict[str, dict[str, float]]) -> None:
    rows = []
    for scope in ("retrieve", "rerank"):
        values = metrics.get(scope)
        if values:
            rows.append((scope, values))
    if rows:
        names = _headline([values for _, values in rows])
        _print_table(
            ["scope", *names], [[scope, *[_fmt(v.get(n)) for n in names]] for scope, v in rows]
        )
    answer = metrics.get("answer")
    if answer:
        print("answer: " + "  ".join(f"{k}={_fmt(v)}" for k, v in answer.items()))
    data = metrics.get("data")
    if data and data.get("unreachable_evidence"):
        print(
            f"note: {data['unreachable_evidence']:.0f} gold passage(s) are not covered by any "
            "chunk (see per_query.jsonl)"
        )


def _short_stats(stats: dict[str, Any]) -> str:
    parts = []
    for key, value in stats.items():
        if isinstance(value, dict | list):
            continue
        parts.append(f"{key}={_fmt(value) if isinstance(value, float) else value}")
    return _one_line(" ".join(parts), 70)


def _fmt(value: Any) -> str:
    if value is None:
        return "-"
    if isinstance(value, float):
        return f"{value:.3f}"
    return str(value)


def _one_line(text: str, width: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= width else text[: width - 3] + "..."


def _indent(text: str) -> str:
    return "\n".join("  " + line for line in text.splitlines())


def _print_table(headers: list[str], rows: list[list[str]]) -> None:
    widths = [len(h) for h in headers]
    for row in rows:
        for i, cell in enumerate(row):
            widths[i] = max(widths[i], len(cell))
    print("  ".join(h.ljust(w) for h, w in zip(headers, widths, strict=True)))
    print("  ".join("-" * w for w in widths))
    for row in rows:
        print("  ".join(c.ljust(w) for c, w in zip(row, widths, strict=True)).rstrip())


def _print_json(value: Any) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    raise SystemExit(main())

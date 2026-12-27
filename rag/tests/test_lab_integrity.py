"""Cases where the lab would silently report a wrong or mixed result: outputs replaced under the
same key, outputs changed on disk, a replacement that fails halfway, and comparisons across
different data. Each was reproduced by an independent review before it was fixed."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

from aibw_rag.cli import compare, main
from aibw_rag.core.artifacts import ArtifactStore
from aibw_rag.core.config import load_experiment
from aibw_rag.core.errors import ArtifactError, DataError, StageFailed
from aibw_rag.core.models import RESULTS_FILE
from aibw_rag.core.stage import Lab, StageContext
from aibw_rag.pipeline import QuerySession, run_experiment
from aibw_rag.stages import evaluate, parse, retrieve

from .conftest import QA, Mini


def _statuses(run: object) -> dict[str, str]:
    return {r.stage: r.status for r in run.results}  # type: ignore[attr-defined]


def _hit1(lab: Lab, name: str) -> float:
    latest = lab.registry.latest_metrics(name)
    assert latest is not None
    return latest["metrics"]["retrieve"]["hit@1"]


def test_forced_rerun_stops_other_experiments_from_reusing_what_was_built_on_the_old_output(
    mini: Mini, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two experiments share one retrieve output. Retrieval code changes without a version bump
    (simulated: rankings reversed) and one experiment is re-run with force. The other experiment
    must not keep serving the evaluation computed from the replaced files."""
    lab = Lab(mini.data_dir)
    first = load_experiment(mini.experiment("first"))
    second = load_experiment(mini.experiment("second"))
    mini.edit(second.path, 'kind = "extractive"', 'kind = "extractive"\nmax_sentences = 1')
    second = load_experiment(second.path)

    run_a, run_b = run_experiment(lab, first), run_experiment(lab, second)
    assert run_a.result("retrieve").key == run_b.result("retrieve").key  # really shared
    assert _hit1(lab, "first") == _hit1(lab, "second") == 1.0

    original = retrieve.search

    def reversed_search(query: str, legs: object, config: object) -> tuple[list, dict]:
        hits, timing = original(query, legs, config)  # type: ignore[arg-type]
        worst_first = [
            type(h)(h.chunk_id, rank, h.score, h.detail)
            for rank, h in enumerate(reversed(hits), start=1)
        ]
        return worst_first, timing

    monkeypatch.setattr(retrieve, "search", reversed_search)
    forced = run_experiment(lab, first, force_from="retrieve")
    assert forced.ok and forced.result("retrieve").key == run_a.result("retrieve").key
    assert _hit1(lab, "first") < 1.0

    again = run_experiment(lab, second)
    statuses = _statuses(again)
    # The replaced retrieve output is the current one, and "first" already reranked it with
    # the same settings. Everything specific to "second" is computed again from the new files.
    assert statuses["retrieve"] == statuses["rerank"] == "reused"
    assert again.result("rerank").key != run_b.result("rerank").key
    assert statuses["generate"] == statuses["evaluate"] == "succeeded"
    assert _hit1(lab, "second") == _hit1(lab, "first")


def test_forced_rerun_with_identical_output_keeps_later_stages_reusable(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run_experiment(lab, cfg)
    forced = run_experiment(lab, cfg, force_from="chunk", until="chunk")
    assert _statuses(forced) == {"parse": "reused", "chunk": "succeeded"}
    # Chunking is deterministic: same files, so nothing after it has to be recomputed.
    assert set(_statuses(run_experiment(lab, cfg)).values()) == {"reused"}


def test_output_changed_on_disk_to_the_same_size_is_rebuilt_not_reused(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    first = run_experiment(lab, cfg)
    results = first.result("retrieve").artifact.file(RESULTS_FILE)
    data = results.read_bytes()
    assert b'"rank": 1' in data
    results.write_bytes(data.replace(b'"rank": 1', b'"rank": 9'))
    assert results.stat().st_size == len(data)

    again = run_experiment(lab, cfg)
    assert again.ok and _statuses(again)["retrieve"] == "succeeded"
    assert '"rank": 9' not in results.read_text(encoding="utf-8")
    assert _hit1(lab, "mini") == 1.0


def test_question_session_refuses_a_damaged_index(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run = run_experiment(lab, cfg, until="index")
    stored = run.result("index", "bm25").artifact.path
    manifest = json.loads((stored / "manifest.json").read_text("utf-8"))
    target = stored / manifest["files"][0]["name"]
    data = bytearray(target.read_bytes())
    data[-1] ^= 0xFF
    target.write_bytes(bytes(data))
    with pytest.raises(DataError, match="no stored output for index"):
        QuerySession(lab, cfg)


def _commit(store: ArtifactStore, key: str, text: str, *, replace: bool = False) -> Path:
    tmp = store.begin("parse", key)
    (tmp / "a.txt").write_text(text, encoding="utf-8")
    (tmp / "b.txt").write_text(text, encoding="utf-8")
    return store.commit(tmp, "parse", key, {}, replace=replace).path


def test_replacement_that_cannot_move_the_old_output_leaves_it_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """On Windows a file held open by another program blocks the replacement. The old output must
    survive complete (it used to be deleted file by file until the locked one)."""
    store = ArtifactStore(tmp_path)
    key = "a" * 64
    final = _commit(store, key, "old")
    real_replace = os.replace

    def locked(src: str | Path, dst: str | Path) -> None:
        if Path(src) == final:
            raise PermissionError(13, "The process cannot access the file", str(src))
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", locked)
    with pytest.raises(ArtifactError, match="cannot replace the stored parse output"):
        _commit(store, key, "new", replace=True)
    monkeypatch.undo()

    assert sorted(p.name for p in final.iterdir()) == ["a.txt", "b.txt", "manifest.json"]
    found = store.find("parse", key)
    assert found is not None and found.file("b.txt").read_text(encoding="utf-8") == "old"


@pytest.mark.skipif(sys.platform != "win32", reason="open files block renames only on Windows")
def test_forced_stage_with_an_open_file_fails_without_losing_the_stored_output(
    tmp_path: Path,
) -> None:
    """The real thing, no patching: hold a stored file open and force the stage again."""
    lab = Lab(tmp_path)

    def write(ctx: StageContext) -> None:
        (ctx.out_dir / "a.txt").write_text("x", encoding="utf-8")
        (ctx.out_dir / "z.txt").write_text("x", encoding="utf-8")

    stored = lab.run_stage(stage="parse", version="1", config={}, fn=write).artifact
    with (stored.path / "z.txt").open("rb"):
        with pytest.raises(StageFailed) as failure:
            lab.run_stage(stage="parse", version="1", config={}, fn=write, force=True)
        assert isinstance(failure.value.cause, ArtifactError)
        assert sorted(p.name for p in stored.path.iterdir()) == ["a.txt", "manifest.json", "z.txt"]
    assert lab.store.verify(stored) == []
    again = lab.run_stage(stage="parse", version="1", config={}, fn=write)
    assert again.status == "reused"
    assert lab.run_stage(stage="parse", version="1", config={}, fn=write, force=True).status == (
        "succeeded"
    )


def test_compare_warns_when_question_sets_or_source_files_differ(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    run_experiment(lab, load_experiment(mini.experiment("first")))
    run_experiment(lab, load_experiment(mini.experiment("second")))
    same = compare(lab, [])
    assert same["warnings"] == []
    assert same["experiments"][0]["eval_sha256"] == same["experiments"][1]["eval_sha256"]

    mini.write_qa(QA[1:])  # one question fewer for the third experiment
    run_experiment(lab, load_experiment(mini.experiment("third")))
    table = compare(lab, ["first", "third"])
    assert len(table["warnings"]) == 1
    assert table["warnings"][0].startswith("question sets differ")
    assert "first (" in table["warnings"][0] and "third (" in table["warnings"][0]

    (mini.experiments_dir / "corpus" / "extra.md").write_text(
        "# 덤\n새 자료다.\n", encoding="utf-8"
    )
    run_experiment(lab, load_experiment(mini.experiment("fourth")))
    both = compare(lab, ["first", "fourth"])
    assert [w.split(" differ")[0] for w in both["warnings"]] == ["question sets", "source files"]


def test_compare_flags_an_evaluation_whose_inputs_were_replaced_afterwards(
    mini: Mini, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ "second" is not run again after "first" replaced the retrieve output they share. Its old
    evaluation is still the latest one on record, and it must not pass as current."""
    lab = Lab(mini.data_dir)
    first = load_experiment(mini.experiment("first"))
    second = load_experiment(mini.experiment("second"))
    run_experiment(lab, first)
    run_experiment(lab, second)
    assert compare(lab, [])["warnings"] == []

    original = retrieve.search
    monkeypatch.setattr(
        retrieve, "search", lambda q, legs, cfg: (original(q, legs, cfg)[0][::-1], {"total": 0.0})
    )
    assert run_experiment(lab, first, force_from="retrieve").ok
    monkeypatch.undo()

    table = compare(lab, [])
    by_name = {e["experiment"]: e for e in table["experiments"]}
    assert by_name["first"]["stale"] == [] and by_name["second"]["stale"] == ["retrieve"]
    assert len(table["warnings"]) == 1 and table["warnings"][0].startswith("second: ")

    assert run_experiment(lab, second).ok  # running it again clears the warning
    assert compare(lab, [])["warnings"] == []


def test_staleness_is_followed_through_the_chain(mini: Mini) -> None:
    """An embedding replaced upstream makes the evaluation stale although the files the
    evaluation read directly are untouched."""
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run = run_experiment(lab, cfg)
    embedding = run.result("embed", "bm25").artifact
    assert compare(lab, [])["warnings"] == []

    # Replace the embedding output under its key with different content, as a forced re-run
    # after a code change would.
    tmp = lab.store.begin("embed", embedding.key)
    for path in embedding.path.iterdir():
        if path.name != "manifest.json":
            (tmp / path.name).write_bytes(path.read_bytes())
    (tmp / "note.txt").write_text("rebuilt", encoding="utf-8")
    lab.store.commit(tmp, "embed", embedding.key, {}, replace=True)

    table = compare(lab, [])
    assert table["experiments"][0]["stale"] == ["embed"]


def test_cached_question_session_notices_replaced_outputs(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run_experiment(lab, cfg, until="index")
    session = QuerySession(lab, cfg)
    assert session.is_current()
    assert run_experiment(lab, cfg, until="index").ok and session.is_current()  # reuse only
    assert run_experiment(lab, cfg, until="index", force_from="index").ok
    assert session.is_current()  # the rebuilt index has the same content
    index_dir = [r for r in run_experiment(lab, cfg, until="index").results if r.stage == "index"]
    target = index_dir[0].artifact.path / "manifest.json"
    manifest = json.loads(target.read_text("utf-8"))
    manifest["files"][0]["sha256"] = "0" * 64
    target.write_text(json.dumps(manifest), encoding="utf-8")
    assert not session.is_current()


def test_rerank_metrics_never_claim_a_depth_beyond_the_retrieved_list(mini: Mini) -> None:
    # top_k = 2 but top_n = 3: the reranked list has at most 2 entries, so "@3" must not exist.
    path = mini.experiment()
    mini.edit(path, "top_k = 5", "top_k = 2")
    lab = Lab(mini.data_dir)
    assert run_experiment(lab, load_experiment(path)).ok
    latest = lab.registry.latest_metrics("mini")
    assert latest is not None
    for scope in ("retrieve", "rerank"):
        ks = {int(n.split("@")[1]) for n in latest["metrics"][scope] if "@" in n}
        assert ks and max(ks) == 2, (scope, ks)


def test_old_working_folders_are_swept_and_fresh_ones_kept(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    old, fresh = store.begin("parse", "a" * 64), store.begin("parse", "b" * 64)
    (old / "x.txt").write_text("x", encoding="utf-8")
    two_days_ago = old.stat().st_mtime - 2 * 24 * 3600
    os.utime(old, (two_days_ago, two_days_ago))
    assert store.sweep() == {"removed": 1, "restored": 0}
    assert not old.exists() and fresh.exists()


def test_opening_the_lab_never_clears_working_folders(mini: Mini) -> None:
    # A folder's age says when it was made, not whether a long stage still writes into it, so
    # clearing is an explicit command and not something that happens when a lab is opened.
    lab = Lab(mini.data_dir)
    working = lab.store.begin("embed", "c" * 64)
    long_ago = working.stat().st_mtime - 30 * 24 * 3600
    os.utime(working, (long_ago, long_ago))
    Lab(mini.data_dir).close()
    assert working.exists()


def test_clean_restores_an_output_whose_replacement_never_arrived(mini: Mini) -> None:
    """A forced re-run moves the old output aside before the new one is in place. If the process
    dies in between, the moved folder is the only copy: clean puts it back, it does not delete."""
    lab = Lab(mini.data_dir)
    run = run_experiment(lab, load_experiment(mini.experiment()), until="chunk")
    stored = run.result("chunk").artifact
    before = stored.content_digest()
    aside = stored.path.parent.parent / ".tmp" / f"trash-chunk-{stored.path.name}-deadbeef"
    aside.parent.mkdir(exist_ok=True)
    os.replace(stored.path, aside)
    long_ago = aside.stat().st_mtime - 30 * 24 * 3600
    os.utime(aside, (long_ago, long_ago))

    assert main(["--data-dir", str(mini.data_dir), "clean"]) == 0
    assert not aside.exists() and stored.content_digest() == before
    assert lab.store.find("chunk", stored.key) is not None


def test_a_manifest_of_the_wrong_shape_counts_as_replaced_not_as_a_crash(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    run = run_experiment(lab, cfg)
    session = QuerySession(lab, cfg)
    manifest = run.result("index", "bm25").artifact.path / "manifest.json"
    original = manifest.read_bytes()
    for broken in (
        "[]",
        "null",
        '{"files": [1]}',
        '{"files": "x"}',
        '{"files": [], "inputs": [1]}',
    ):
        manifest.write_text(broken, encoding="utf-8")
        assert not session.is_current(), broken
        assert compare(lab, [])["experiments"][0]["stale"] == ["index"], broken
    manifest.write_bytes(original)
    assert session.is_current() and compare(lab, [])["warnings"] == []


def test_a_reused_run_under_a_new_package_version_is_not_a_different_evaluation(
    mini: Mini, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(mini.data_dir)
    run_experiment(lab, load_experiment(mini.experiment("first")))
    run_experiment(lab, load_experiment(mini.experiment("second")))
    monkeypatch.setattr("aibw_rag.core.stage.__version__", "9.9.9")
    run_experiment(lab, load_experiment(mini.experiment("second")))  # everything reused
    assert compare(lab, [])["warnings"] == []


def test_compare_warns_when_the_evaluation_code_differs(
    mini: Mini, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(mini.data_dir)
    run_experiment(lab, load_experiment(mini.experiment("first")))
    monkeypatch.setattr(evaluate, "VERSION", evaluate.VERSION + "-next")
    run_experiment(lab, load_experiment(mini.experiment("second")))
    warnings = compare(lab, [])["warnings"]
    assert len(warnings) == 1 and warnings[0].startswith("stage code versions differ")


def test_compare_warns_when_an_earlier_stage_ran_with_other_code(
    mini: Mini, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not only the evaluation: numbers computed from a text another parser produced are not
    comparable either, although both runs carry the same evaluate version."""
    lab = Lab(mini.data_dir)
    run_experiment(lab, load_experiment(mini.experiment("first")))
    assert compare(lab, [])["warnings"] == []
    monkeypatch.setattr(parse, "VERSION", parse.VERSION + "-next")
    run_experiment(lab, load_experiment(mini.experiment("second")))
    table = compare(lab, [])
    assert len(table["warnings"]) == 1
    assert table["warnings"][0].startswith("stage code versions differ")
    versions = {e["experiment"]: e["stage_versions"].split() for e in table["experiments"]}
    assert f"parse.{parse.VERSION}" in versions["second"]
    assert f"parse.{parse.VERSION}" not in versions["first"]
    assert len(versions["first"]) == 8  # every stage of the chain


def test_clean_returns_the_newest_of_two_interrupted_replacements(mini: Mini) -> None:
    lab = Lab(mini.data_dir)
    run = run_experiment(lab, load_experiment(mini.experiment()), until="chunk")
    stored = run.result("chunk").artifact
    tmp = stored.path.parent.parent / ".tmp"
    tmp.mkdir(exist_ok=True)
    newer = tmp / f"trash-chunk-{stored.path.name}-aaaaaaaa"  # sorts first by name
    older = tmp / f"trash-chunk-{stored.path.name}-bbbbbbbb"
    os.replace(stored.path, newer)
    older.mkdir()
    (older / "old.txt").write_text("an earlier copy", encoding="utf-8")
    stray = tmp / "leftover.bin"
    stray.write_bytes(b"x")
    now = newer.stat().st_mtime
    os.utime(newer, (now - 40 * 3600, now - 40 * 3600))
    for path in (older, stray):
        os.utime(path, (now - 90 * 3600, now - 90 * 3600))
    os.utime(older, (now - 90 * 3600, now - 90 * 3600))
    # Reversed names: the choice is by time, not by name.
    assert lab.store.sweep() == {"removed": 2, "restored": 1}
    assert lab.store.verify(stored) == [] and not stray.exists() and not older.exists()


@pytest.mark.parametrize("edit", ['"inputs": null', '"inputs": []', '"stats": 3'])
def test_an_output_with_a_hand_edited_manifest_is_built_again(mini: Mini, edit: str) -> None:
    """The store's check and the reader of a manifest once disagreed: such an output passed the
    check, was reused for ever, and every reader of it crashed."""
    lab = Lab(mini.data_dir)
    cfg = load_experiment(mini.experiment())
    stored = run_experiment(lab, cfg, until="parse").result("parse").artifact
    path = stored.path / "manifest.json"
    manifest = json.loads(path.read_text("utf-8"))
    name, value = edit.split(": ")
    manifest[json.loads(name)] = json.loads(value)
    path.write_text(json.dumps(manifest), encoding="utf-8")

    assert lab.store.find("parse", stored.key) is None
    with pytest.raises(ArtifactError):
        stored.manifest()
    again = run_experiment(lab, cfg, until="parse").result("parse")
    assert again.status == "succeeded" and isinstance(again.artifact.manifest()["stats"], dict)

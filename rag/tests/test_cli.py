"""Command line, driven through ``main`` with real stages and a temporary data folder."""

from __future__ import annotations

import copy
import json

import pytest

from aibw_rag.cli import main

from .conftest import QA, Mini


def _cli(mini: Mini, *args: str) -> list[str]:
    return [
        "--data-dir",
        str(mini.data_dir),
        "--experiments-dir",
        str(mini.experiments_dir),
        *args,
    ]


def test_run_prints_stages_and_metrics_then_reuses(
    mini: Mini, capsys: pytest.CaptureFixture
) -> None:
    assert main(_cli(mini, "run", "mini")) == 0
    out = capsys.readouterr().out
    assert "experiment: mini" in out and "embed[bm25]" in out and "succeeded" in out
    assert "hit@1" in out and "1.000" in out and "answered_rate=1.000" in out

    assert main(_cli(mini, "run", "mini", "--json")) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["ok"] and summary["failure"] is None
    assert {s["status"] for s in summary["stages"]} == {"reused"}
    assert summary["metrics"]["retrieve"]["mrr"] == 1.0


def test_run_by_file_path_and_until(mini: Mini, capsys: pytest.CaptureFixture) -> None:
    path = mini.experiments_dir / "mini.toml"
    assert main(_cli(mini, "run", str(path), "--until", "chunk", "--json")) == 0
    summary = json.loads(capsys.readouterr().out)
    assert [s["stage"] for s in summary["stages"]] == ["parse", "chunk"]
    assert summary["metrics"] is None


def test_failed_run_exits_1_and_history_shows_the_error(
    mini: Mini, capsys: pytest.CaptureFixture
) -> None:
    broken = copy.deepcopy(QA)
    broken[0]["evidence"][0]["quote"] = "자료에 없는 문장이다."
    mini.write_qa(broken)
    assert main(_cli(mini, "run", "mini")) == 1
    captured = capsys.readouterr()
    assert "FAILED at evaluate" in captured.err and "aibw-rag show" in captured.err
    assert "generate" in captured.out  # the stages before it are listed as done

    assert main(_cli(mini, "runs", "--status", "failed", "--json")) == 0
    failed = json.loads(capsys.readouterr().out)
    assert len(failed) == 1 and failed[0]["stage"] == "evaluate"
    run_id = failed[0]["id"]

    assert main(_cli(mini, "show", str(run_id))) == 0
    shown = capsys.readouterr().out
    assert "DataError" in shown and "자료에 없는 문장이다." in shown and "Traceback" in shown

    assert main(_cli(mini, "inspect", str(run_id))) == 2  # a failed run stored nothing
    assert "has no stored output" in capsys.readouterr().err
    assert main(_cli(mini, "verify", str(run_id))) == 2


def test_history_inspect_and_verify(mini: Mini, capsys: pytest.CaptureFixture) -> None:
    assert main(_cli(mini, "run", "mini")) == 0
    capsys.readouterr()
    assert main(_cli(mini, "runs", "--stage", "chunk", "--json")) == 0
    chunk_run = json.loads(capsys.readouterr().out)[0]
    run_id = str(chunk_run["id"])

    assert main(_cli(mini, "runs")) == 0
    listing = capsys.readouterr().out
    assert "evaluate" in listing and "mini" in listing

    assert main(_cli(mini, "inspect", run_id)) == 0
    assert "chunks.jsonl" in capsys.readouterr().out
    assert main(_cli(mini, "inspect", run_id, "--file", "chunks.jsonl", "--limit", "2")) == 0
    lines = capsys.readouterr().out.strip().splitlines()
    assert len(lines) == 2 and json.loads(lines[0])["source_path"] == "bm25.md"
    assert main(_cli(mini, "inspect", run_id, "--file", "../lab.sqlite3")) == 2
    assert "has no file" in capsys.readouterr().err

    assert main(_cli(mini, "verify", run_id)) == 0
    assert "intact" in capsys.readouterr().out
    stored = mini.data_dir / chunk_run["artifact_dir"] / "chunks.jsonl"
    text = stored.read_text(encoding="utf-8")
    stored.write_text(text.replace("청킹", "청컹", 1), encoding="utf-8")  # same size
    assert main(_cli(mini, "verify", run_id)) == 1
    assert "DAMAGED" in capsys.readouterr().out

    assert main(_cli(mini, "show", "9999")) == 2
    assert "does not exist" in capsys.readouterr().err


def test_ask_and_compare(mini: Mini, capsys: pytest.CaptureFixture) -> None:
    assert main(_cli(mini, "ask", "mini", "재현율이란?")) == 2  # nothing built yet
    assert "run the experiment" in capsys.readouterr().err

    mini.experiment("other", None)
    mini.edit(mini.experiments_dir / "other.toml", 'kind = "bm25"', 'kind = "tfidf"')
    assert main(_cli(mini, "run", "mini")) == 0
    assert main(_cli(mini, "run", "other")) == 0
    capsys.readouterr()

    assert main(_cli(mini, "ask", "mini", "재현율이란 무엇인가?")) == 0
    out = capsys.readouterr().out
    assert "재현율은 찾아야 할 근거 가운데 실제로 찾은 비율이다." in out
    assert "evaluation.md > 평가 > 재현율" in out and "[1]" in out

    assert main(_cli(mini, "ask", "mini", "재현율이란 무엇인가?", "--json", "--no-log")) == 0
    trace = json.loads(capsys.readouterr().out)
    assert trace["reranked"][0]["source_path"] == "evaluation.md" and "query_log_id" not in trace

    assert main(_cli(mini, "compare")) == 0
    table = capsys.readouterr().out
    assert "mini" in table and "other" in table and "mrr" in table
    assert main(_cli(mini, "compare", "mini", "ghost", "--scope", "answer", "--json")) == 0
    data = json.loads(capsys.readouterr().out)
    assert [e["experiment"] for e in data["experiments"]] == ["mini"]
    assert data["missing"] == ["ghost"]
    assert "citation_recall" in data["experiments"][0]["metrics"]["answer"]


def test_experiments_listing_marks_invalid_files(mini: Mini, capsys: pytest.CaptureFixture) -> None:
    (mini.experiments_dir / "broken.toml").write_text('name = "broken"\n', encoding="utf-8")
    assert main(_cli(mini, "experiments", "--json")) == 0
    entries = {e["name"]: e for e in json.loads(capsys.readouterr().out)}
    assert entries["mini"]["valid"] and entries["mini"]["retrievers"] == ["bm25"]
    assert not entries["broken"]["valid"] and "[corpus] is required" in entries["broken"]["error"]
    assert main(_cli(mini, "experiments")) == 0
    assert "INVALID" in capsys.readouterr().out


def test_unknown_experiment_and_bad_name(mini: Mini, capsys: pytest.CaptureFixture) -> None:
    assert main(_cli(mini, "run", "ghost")) == 2
    assert "experiment file not found" in capsys.readouterr().err
    assert main(_cli(mini, "run", "../no-such-folder/ghost")) == 2
    assert "neither an experiment file nor a valid experiment name" in capsys.readouterr().err
    assert not mini.data_dir.joinpath("artifacts", "parse").exists()


def test_serve_opens_the_lab_screen_unless_told_not_to(
    mini: Mini, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    import time

    import uvicorn

    opened: list[str] = []
    served: list[tuple[str, int]] = []

    def fake_run(app: object, host: str, port: int) -> None:
        served.append((host, port))
        time.sleep(1.5)  # the browser is opened shortly after the server starts

    monkeypatch.setattr(uvicorn, "run", fake_run)
    monkeypatch.setattr("aibw_rag.cli.webbrowser.open", lambda url: opened.append(url))
    base = ["--data-dir", str(mini.data_dir), "--experiments-dir", str(mini.experiments_dir)]

    assert main([*base, "serve", "--port", "8599"]) == 0
    assert opened == ["http://127.0.0.1:8599/"] and served == [("127.0.0.1", 8599)]
    assert "http://127.0.0.1:8599/" in capsys.readouterr().out

    assert main([*base, "serve", "--port", "8599", "--no-open"]) == 0
    assert opened == ["http://127.0.0.1:8599/"]  # not opened a second time


def test_serve_started_twice_shows_the_running_lab_instead_of_failing(
    mini: Mini, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The launcher pressed again after the tab was closed must lead back to the screen."""
    import socket
    import threading
    import time
    import urllib.request

    import uvicorn

    from aibw_rag.api import create_app

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    config = uvicorn.Config(
        create_app(mini.data_dir, mini.experiments_dir), host="127.0.0.1", port=port
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(100):
            try:
                opener.open(f"http://127.0.0.1:{port}/health", timeout=1).close()
                break
            except OSError:
                time.sleep(0.1)
        opened: list[str] = []
        ran: list[int] = []
        monkeypatch.setattr("aibw_rag.cli.webbrowser.open", lambda url: opened.append(url))
        monkeypatch.setattr(uvicorn, "run", lambda *a, **k: ran.append(1))
        base = ["--data-dir", str(mini.data_dir), "--experiments-dir", str(mini.experiments_dir)]
        assert main([*base, "serve", "--port", str(port)]) == 0
        assert opened == [f"http://127.0.0.1:{port}/"] and ran == []
        assert "이미 켜져" in capsys.readouterr().out
        assert main([*base, "serve", "--port", str(port), "--no-open"]) == 0
        assert len(opened) == 1 and ran == []
    finally:
        server.should_exit = True
        thread.join(10)

    # Something that is not a lab holds the port: say so, do not open anything.
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen(1)
        taken = other.getsockname()[1]
        assert main([*base, "serve", "--port", str(taken)]) == 2
    assert len(opened) == 1 and ran == []
    assert "다른 프로그램" in capsys.readouterr().err

    # Occupants that answer, but not like a lab: no crash, no long wait, never taken for a lab.
    def occupant(reply: bytes, drip: float = 0.0) -> tuple[socket.socket, int]:
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)

        def serve() -> None:
            while True:
                try:
                    conn, _ = listener.accept()
                except OSError:
                    return
                try:
                    for i in range(len(reply)) if drip else [None]:
                        conn.sendall(reply[i : i + 1] if drip else reply)
                        time.sleep(drip)
                except OSError:
                    pass
                finally:
                    conn.close()

        threading.Thread(target=serve, daemon=True).start()
        return listener, listener.getsockname()[1]

    elsewhere = f"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/health\r\n\r\n"
    for reply, drip in (
        (b"SSH-2.0-OpenSSH_9.5\r\n", 0.0),
        (b"HTTP/1.1 abc OK\r\n\r\n", 0.0),
        (elsewhere.encode(), 0.0),
        (b"HTTP/1.1 200 OK\r\nContent-Length: 400\r\n\r\n" + b"x" * 400, 0.3),
    ):
        listener, taken = occupant(reply, drip)
        started = time.perf_counter()
        try:
            assert main([*base, "serve", "--port", str(taken)]) == 2, reply
        finally:
            listener.close()
        assert time.perf_counter() - started < 8
    assert len(opened) == 1 and ran == []

"""HTTP API through FastAPI's test client, with real stages behind it."""

from __future__ import annotations

import copy
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from aibw_rag.api import create_app
from aibw_rag.core.stage import Lab

from .conftest import LOCAL, QA, Mini


@pytest.fixture
def client(mini: Mini) -> Iterator[TestClient]:
    with TestClient(create_app(mini.data_dir, mini.experiments_dir), base_url=LOCAL) as c:
        yield c


def test_health_and_experiment_listing(mini: Mini, client: TestClient) -> None:
    assert client.get("/health").json()["status"] == "ok"
    (mini.experiments_dir / "broken.toml").write_text('name = "broken"\n', encoding="utf-8")
    listed = {e["name"]: e for e in client.get("/experiments").json()["experiments"]}
    assert listed["mini"]["valid"] and listed["mini"]["last_run"] is None
    assert not listed["broken"]["valid"] and "[corpus]" in listed["broken"]["error"]

    detail = client.get("/experiments/mini").json()
    assert detail["settings"]["chunk"]["strategy"] == "heading"
    assert detail["settings"]["retrievers"][0]["embed"]["k1"] == 1.2  # defaults filled in
    assert client.get("/experiments/broken").status_code == 422


def test_run_then_history_files_and_compare(mini: Mini, client: TestClient) -> None:
    response = client.post("/experiments/mini/run", json={})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] and [s["stage"] for s in body["stages"]][-1] == "evaluate"
    assert body["metrics"]["retrieve"]["hit@1"] == 1.0

    again = client.post("/experiments/mini/run", json={"force_from": "rerank"}).json()
    assert [s["status"] for s in again["stages"]] == ["reused"] * 5 + ["succeeded"] * 3

    last = client.get("/experiments").json()["experiments"][0]["last_run"]
    assert last["stage"] == "evaluate" and last["status"] == "succeeded"

    runs = client.get("/runs", params={"experiment": "mini", "stage": "chunk"}).json()["runs"]
    assert len(runs) == 2 and {r["status"] for r in runs} == {"succeeded", "reused"}
    run_id = runs[0]["id"]
    assert client.get(f"/runs/{run_id}").json()["config"]["strategy"] == "heading"

    files = client.get(f"/runs/{run_id}/files").json()["files"]
    assert [f["name"] for f in files] == ["chunks.jsonl"]
    preview = client.get(f"/runs/{run_id}/files/chunks.jsonl", params={"limit": 1}).json()
    assert len(preview["lines"]) == 1 and '"source_path": "bm25.md"' in preview["lines"][0]

    compared = client.get("/compare", params={"experiments": "mini,ghost"}).json()
    assert compared["missing"] == ["ghost"]
    assert compared["experiments"][0]["metrics"]["retrieve"]["mrr"] == 1.0


def test_ask_returns_the_full_trace(mini: Mini, client: TestClient) -> None:
    early = client.post("/experiments/mini/ask", json={"query": "재현율이란?"})
    assert early.status_code == 409 and early.json()["error"]["code"] == "DATA_PROBLEM"

    assert client.post("/experiments/mini/run", json={"until": "index"}).status_code == 200
    response = client.post(
        "/experiments/mini/ask", json={"query": "재현율이란 무엇인가?", "top_k": 2}
    )
    assert response.status_code == 200
    trace = response.json()
    assert trace["reranked"][0]["source_path"] == "evaluation.md"
    assert "재현율은 찾아야 할 근거" in trace["answer"]["text"]
    assert trace["answer"]["citations"][0]["heading_path"] == ["평가", "재현율"]
    assert "재현율이란 무엇인가?" in trace["answer"]["prompt"]
    assert trace["query_log_id"] >= 1

    # The cached session must not survive a corpus change.
    mini.edit(mini.experiments_dir / "corpus" / "evaluation.md", "비율이다", "몫이다")
    stale = client.post("/experiments/mini/ask", json={"query": "재현율이란 무엇인가?"})
    assert (
        stale.status_code == 409
        and "no stored output for parse" in stale.json()["error"]["message"]
    )


def test_failed_stage_is_reported_with_its_run(mini: Mini, client: TestClient) -> None:
    broken = copy.deepcopy(QA)
    broken[2]["evidence"][0]["quote"] = "자료에 없는 문장이다."
    mini.write_qa(broken)
    response = client.post("/experiments/mini/run", json={})
    assert response.status_code == 409
    failure = response.json()["failure"]
    assert failure["stage"] == "evaluate" and "q3" in failure["error"]
    row = client.get(f"/runs/{failure['run_id']}").json()
    assert row["status"] == "failed" and "Traceback" in row["traceback"]
    assert client.get(f"/runs/{failure['run_id']}/files").status_code == 404


@pytest.mark.parametrize(
    ("method", "url", "body", "status"),
    [
        ("get", "/experiments/ghost", None, 404),
        ("get", "/experiments/..%2F..%2Fsecret", None, 404),
        ("get", "/experiments/Mini", None, 404),
        ("post", "/experiments/ghost/run", {}, 404),
        ("post", "/experiments/mini/run", {"until": "deploy"}, 422),
        ("post", "/experiments/mini/run", {"untill": "chunk"}, 422),
        ("post", "/experiments/mini/ask", {"query": ""}, 422),
        ("post", "/experiments/mini/ask", {"query": "x", "top_k": 0}, 422),
        ("get", "/runs/12345", None, 404),
        ("get", "/runs/abc", None, 422),
        ("get", "/runs?limit=0", None, 422),
    ],
)
def test_bad_requests(
    client: TestClient, method: str, url: str, body: dict | None, status: int
) -> None:
    response = client.post(url, json=body) if method == "post" else client.get(url)
    assert response.status_code == status
    error = response.json()["error"]  # one shape for every error, framework errors included
    assert set(error) == {"code", "message"} and error["message"]


def test_unparseable_bodies_and_unknown_paths_use_the_same_error_shape(client: TestClient) -> None:
    headers = {"Content-Type": "application/json"}
    broken = client.post("/experiments/mini/ask", content=b'{"query"', headers=headers)
    assert broken.status_code == 422 and broken.json()["error"]["code"] == "INVALID_REQUEST"
    not_utf8 = client.post("/experiments/mini/ask", content=b"\xff\xfe{}", headers=headers)
    assert not_utf8.status_code in (400, 422) and "error" in not_utf8.json()
    missing = client.get("/no/such/path")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "NOT_FOUND"
    wrong_method = client.delete("/runs")
    assert wrong_method.status_code == 405 and wrong_method.json()["error"]["code"] == "BAD_REQUEST"


def test_files_outside_the_output_are_not_readable(mini: Mini, client: TestClient) -> None:
    client.post("/experiments/mini/run", json={"until": "chunk"})
    run_id = client.get("/runs", params={"stage": "chunk"}).json()["runs"][0]["id"]
    for name in ("..%2F..%2Flab.sqlite3", "manifest.json", "nope.jsonl"):
        assert client.get(f"/runs/{run_id}/files/{name}").status_code == 404
    # The HTTP client collapses "../" itself, so this never reaches the file route at all.
    assert client.get(f"/runs/{run_id}/files/../../lab.sqlite3").status_code in (404, 422)


def test_requests_from_other_sites_are_refused(client: TestClient) -> None:
    evil = client.post("/experiments/mini/run", json={}, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403 and evil.json()["error"]["code"] == "FORBIDDEN_ORIGIN"
    rebound = client.get("/runs", headers={"Host": "evil.example:8590"})
    assert rebound.status_code == 403 and rebound.json()["error"]["code"] == "FORBIDDEN_HOST"
    assert client.get("/runs", headers={"Origin": "http://127.0.0.1:5173"}).status_code == 200
    assert client.get("/runs", headers={"Host": "localhost:8590"}).status_code == 200
    assert client.get("/runs").json() == {"runs": []}  # the refused run did nothing


def test_this_machine_under_its_other_names_and_cross_site_fetches(client: TestClient) -> None:
    for host in ("[::1]", "[::1]:8590", "Localhost:8590", "localhost.:8590", "127.0.0.1"):
        assert client.get("/runs", headers={"Host": host}).status_code == 200, host
    for host in (
        "localhost.evil.example",
        "127.0.0.1.evil.example:8590",
        "[::2]",
        "",
        "testserver",  # the test client's default name is not this machine
        # Values no browser sends; no reading of them may decide who is local.
        "[::1]evil.example",
        "localhost#.evil.example",
        "localhost:evil.example",
        "evil.example@127.0.0.1",
        "localhost:8590:1",
        "local host",
    ):
        assert client.get("/runs", headers={"Host": host}).status_code == 403, host
    for origin in (
        "http://evil.example\\@localhost",
        "x://localhost",
        "http://localhost@evil.example",
        "http://evil.example#@localhost",
        "localhost",
        "null",
    ):
        refused = client.get("/runs", headers={"Origin": origin})
        assert refused.status_code == 403, origin
    for origin in ("http://localhost:5173", "https://LOCALHOST", "http://[::1]:8590"):
        assert client.get("/runs", headers={"Origin": origin}).status_code == 200, origin
    # A request that names its origin only through the fetch metadata.
    crossed = client.post(
        "/experiments/mini/run", json={}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert crossed.status_code == 403 and crossed.json()["error"]["code"] == "FORBIDDEN_ORIGIN"
    assert client.get("/runs", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200
    assert client.get("/runs").json() == {"runs": []}
    same = client.post("/experiments/mini/run", json={}, headers={"Sec-Fetch-Site": "same-origin"})
    assert same.status_code == 200


def test_no_page_of_this_server_loads_anything_from_elsewhere(client: TestClient) -> None:
    assert client.get("/docs").status_code == 404 and client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 200
    assert client.get("/health").json()["app"] == "aibw-rag"


def test_ask_does_not_answer_from_outputs_that_were_replaced(
    mini: Mini, client: TestClient
) -> None:
    """The server keeps opened experiments in memory. After a forced re-run replaced an output
    under the same key, it must not keep answering from the old one."""
    assert client.post("/experiments/mini/run", json={"until": "index"}).status_code == 200
    ask = {"query": QA[0]["query"]}
    first = client.post("/experiments/mini/ask", json=ask)
    assert first.status_code == 200
    assert client.post("/experiments/mini/ask", json=ask).json()["answer"] == first.json()["answer"]

    # Replace the chunk output with different content, as a forced re-run after a code change
    # would. The stored index was built from the old chunks, so it no longer applies.
    lab = Lab(mini.data_dir)
    key = first.json()["artifacts"]["chunk"]
    stored = lab.store.dir_for("chunk", key)
    tmp = lab.store.begin("chunk", key)
    lines = (stored / "chunks.jsonl").read_bytes().splitlines(keepends=True)
    (tmp / "chunks.jsonl").write_bytes(b"".join(lines[:-1]))
    lab.store.commit(tmp, "chunk", key, {}, replace=True)

    stale = client.post("/experiments/mini/ask", json=ask)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "DATA_PROBLEM"
    # Building again from the new chunks makes it answer again.
    assert client.post("/experiments/mini/run", json={"until": "index"}).status_code == 200
    assert client.post("/experiments/mini/ask", json=ask).status_code == 200


def test_unexpected_errors_and_odd_requests_keep_the_error_shape(mini: Mini) -> None:
    with TestClient(
        create_app(mini.data_dir, mini.experiments_dir),
        base_url=LOCAL,
        raise_server_exceptions=False,
    ) as quiet:
        huge = quiet.get("/runs/9223372036854775808")  # beyond a SQLite row id
        assert huge.status_code == 422 and huge.json()["error"]["code"] == "INVALID_REQUEST"
        odd = quiet.get("/health", headers={"Origin": "http://[::1"})  # not a URL
        assert odd.status_code == 403 and odd.json()["error"]["code"] == "FORBIDDEN_ORIGIN"
        big = quiet.post(
            "/experiments/mini/ask",
            content=b'{"query": "' + b"x" * (1024 * 1024) + b'"}',
            headers={"Content-Type": "application/json"},
        )
        assert big.status_code == 413 and big.json()["error"]["code"] == "TOO_LARGE"

        assert quiet.post("/experiments/mini/run", json={"until": "index"}).status_code == 200
        first = quiet.post("/experiments/mini/ask", json={"query": QA[0]["query"]})
        key = first.json()["artifacts"]["index:bm25"]
        manifest = Lab(mini.data_dir).store.dir_for("index", key) / "manifest.json"
        manifest.write_text("[]", encoding="utf-8")  # valid JSON of the wrong shape
        broken = quiet.post("/experiments/mini/ask", json={"query": QA[0]["query"]})
        assert broken.status_code == 409 and broken.json()["error"]["code"] == "DATA_PROBLEM"
        compared = quiet.get("/compare")
        assert compared.status_code == 200

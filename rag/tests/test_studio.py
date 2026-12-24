"""The lab screen's API through FastAPI's test client, with real stages behind it."""

from __future__ import annotations

import threading
import unicodedata
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from aibw_rag import studio
from aibw_rag.api import create_app

from .conftest import CORPUS, Mini

COFFEE = "# 커피\n\n## 추출\n\n에스프레소는 높은 압력으로 짧은 시간에 커피를 추출한다.\n"
GARDEN = "# 화분\n\n## 물 주기\n\n선인장은 흙이 완전히 마른 뒤에 물을 주어야 뿌리가 썩지 않는다.\n"
COFFEE_NAME = "커피 노트.md"
GARDEN_NAME = "화분.md"


def make_client(mini: Mini, examples: Path | None) -> TestClient:
    return TestClient(create_app(mini.data_dir, mini.experiments_dir, examples))


@pytest.fixture
def examples(mini: Mini) -> Path:
    return mini.experiments_dir / "corpus"


@pytest.fixture
def client(mini: Mini, examples: Path) -> Iterator[TestClient]:
    with make_client(mini, examples) as c:
        yield c


@pytest.fixture
def mine(client: TestClient) -> TestClient:
    assert client.post("/studio/settings", json={"source": "mine"}).status_code == 200
    return client


@pytest.fixture
def library(mini: Mini) -> Path:
    return mini.data_dir / "studio" / "library"


def put(client: TestClient, name: str, content: str | bytes) -> Response:
    body = content.encode("utf-8") if isinstance(content, str) else content
    return client.put(f"/studio/files/{quote(name, safe='')}", content=body)


def state(client: TestClient) -> dict[str, Any]:
    response = client.get("/studio/state")
    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    return body


def refused(response: Response, status: int, code: str) -> str:
    """Checks the error shape and that the message is Korean, without a traceback."""
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert set(error) == {"code", "message"} and error["code"] == code
    message: str = error["message"]
    assert any("가" <= c <= "힣" for c in message), message
    assert "Traceback" not in message and "Error" not in message, message
    return message


def ask(client: TestClient, query: str) -> Response:
    return client.post("/studio/ask", json={"query": query})


# -- journeys --------------------------------------------------------------------------------------


def test_my_files_full_journey(mine: TestClient, library: Path) -> None:
    client = mine
    first = state(client)
    assert first["status"] == "empty" and first["files"] == [] and "prepared" not in first
    refused(ask(client, "선인장 물은 언제 주나?"), 409, "NOT_READY")

    assert put(client, COFFEE_NAME, COFFEE).json()["status"] == "needs_prepare"
    uploaded = put(client, GARDEN_NAME, GARDEN).json()
    assert uploaded["status"] == "needs_prepare" and "prepared" not in uploaded
    assert {f["name"]: f["bytes"] for f in uploaded["files"]} == {
        COFFEE_NAME: len(COFFEE.encode()),
        GARDEN_NAME: len(GARDEN.encode()),
    }
    refused(ask(client, "선인장 물은 언제 주나?"), 409, "NOT_READY")

    prepared = client.post("/studio/prepare")
    assert prepared.status_code == 200, prepared.text
    body = prepared.json()
    assert [s["label"] for s in body["steps"]] == [
        "자료 읽기",
        "글 나누기",
        "낱말 분석하기",
        "낱말 색인 만들기",
    ]
    assert not any(s["reused"] for s in body["steps"])
    assert all(s["seconds"] >= 0 for s in body["steps"])
    assert body["state"]["status"] == "ready"
    assert body["state"]["prepared"] == {"n_documents": 2, "n_chunks": 2}
    assert state(client) == body["state"]
    again = client.post("/studio/prepare").json()
    assert all(s["reused"] for s in again["steps"])

    result = ask(client, "선인장 물은 언제 주나?").json()
    assert result["seconds"] >= 0 and not result["answer"]["abstained"]
    assert "선인장" in result["answer"]["text"]
    top = result["evidence"][0]
    assert top["file"] == GARDEN_NAME and top["rank"] == 1 and top["cited"]
    assert top["section"] == "화분" and "선인장" in top["text"]
    assert set(top) == {"rank", "file", "section", "text", "cited"}

    deleted = client.delete(f"/studio/files/{quote(GARDEN_NAME)}").json()
    assert deleted["status"] == "needs_prepare" and "prepared" not in deleted
    assert not (library / GARDEN_NAME).exists()
    refused(ask(client, "선인장 물은 언제 주나?"), 409, "NOT_READY")

    assert client.post("/studio/prepare").json()["state"]["prepared"]["n_documents"] == 1
    result = ask(client, "에스프레소는 어떻게 추출하나?").json()
    assert [e["file"] for e in result["evidence"]] == [COFFEE_NAME]


def test_replacing_a_file_needs_a_new_prepare(mine: TestClient) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    mine.post("/studio/prepare")
    assert ask(mine, "에스프레소 추출").status_code == 200
    replaced = put(mine, COFFEE_NAME, GARDEN).json()
    assert replaced["status"] == "needs_prepare" and len(replaced["files"]) == 1
    refused(ask(mine, "에스프레소 추출"), 409, "NOT_READY")


def test_a_file_changed_outside_the_screen_is_noticed(mine: TestClient, library: Path) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    mine.post("/studio/prepare")
    assert state(mine)["status"] == "ready"
    (library / COFFEE_NAME).write_text(GARDEN, encoding="utf-8")
    assert state(mine)["status"] == "needs_prepare"
    refused(ask(mine, "에스프레소 추출"), 409, "NOT_READY")


def test_readiness_survives_a_restart_and_is_not_a_saved_flag(mini: Mini, examples: Path) -> None:
    with make_client(mini, examples) as first:
        assert first.post("/studio/prepare").status_code == 200
    with make_client(mini, examples) as second:
        assert state(second)["status"] == "ready"
        for index_file in (mini.data_dir / "artifacts" / "index").rglob("*.npy"):
            index_file.unlink()
    with make_client(mini, examples) as third:
        assert state(third)["status"] == "needs_prepare"
        refused(ask(third, "재현율이란?"), 409, "NOT_READY")


def test_example_journey(client: TestClient, examples: Path) -> None:
    before = {p.name: p.read_bytes() for p in examples.iterdir()}
    first = state(client)
    assert first["source"] == "example" and first["method"] == "keyword"
    assert first["example"] == {"available": True, "n_files": len(CORPUS)}
    assert first["status"] == "needs_prepare"
    assert first["limits"] == {
        "max_file_bytes": 20 * 1024 * 1024,
        "max_files": 300,
        "extensions": [".md", ".markdown", ".txt", ".html", ".htm", ".pdf"],
    }
    body = client.post("/studio/prepare").json()
    assert body["state"]["status"] == "ready"
    assert body["state"]["prepared"]["n_documents"] == len(CORPUS)
    result = ask(client, "재현율이란 무엇인가?").json()
    assert result["evidence"][0]["file"] == "evaluation.md"
    assert any(e["cited"] for e in result["evidence"])
    client.post("/studio/settings", json={"method": "meaning"})  # heading chunks
    client.post("/studio/prepare")
    sections = {e["section"] for e in ask(client, "재현율").json()["evidence"]}
    assert "평가 › 재현율" in sections
    client.post("/studio/settings", json={"method": "keyword"})

    # example files cannot be deleted or replaced: the file routes only know the library
    refused(client.delete("/studio/files/bm25.md"), 404, "NOT_FOUND")
    assert put(client, "bm25.md", COFFEE).status_code == 200
    assert {p.name: p.read_bytes() for p in examples.iterdir()} == before
    assert state(client)["status"] == "ready"  # the library is not the selected source


def test_method_switching(client: TestClient) -> None:
    client.post("/studio/prepare")
    for method, labels in (
        ("meaning", ["뜻 분석하기", "뜻 색인 만들기"]),
        ("both", ["낱말 분석하기", "뜻 분석하기", "낱말 색인 만들기", "뜻 색인 만들기"]),
    ):
        switched = client.post("/studio/settings", json={"method": method}).json()
        assert switched["method"] == method and switched["source"] == "example"
        assert switched["status"] == "needs_prepare"
        refused(ask(client, "재현율"), 409, "NOT_READY")
        body = client.post("/studio/prepare").json()
        assert [s["label"] for s in body["steps"]][2:] == labels
        assert body["state"]["status"] == "ready"
        result = ask(client, "재현율이란 무엇인가?")
        assert result.status_code == 200 and result.json()["evidence"]
    # an index prepared earlier is found again
    assert client.post("/studio/settings", json={"method": "keyword"}).json()["status"] == "ready"


@pytest.mark.parametrize("method", ["keyword", "meaning", "both"])
def test_every_method_works_with_one_tiny_file(mine: TestClient, method: str) -> None:
    put(mine, "한 줄.txt", "선인장은 물을 적게 준다.")
    mine.post("/studio/settings", json={"method": method})
    response = mine.post("/studio/prepare")
    assert response.status_code == 200, response.text
    assert ask(mine, "선인장 물").status_code == 200


def test_settings_are_stored(mini: Mini, examples: Path) -> None:
    with make_client(mini, examples) as first:
        first.post("/studio/settings", json={"source": "mine", "method": "both"})
    with make_client(mini, examples) as second:
        assert (state(second)["source"], state(second)["method"]) == ("mine", "both")
    (mini.data_dir / "studio" / "settings.json").write_text("{broken", encoding="utf-8")
    with make_client(mini, examples) as third:
        assert (state(third)["source"], state(third)["method"]) == ("example", "keyword")


def test_the_default_example_folder_is_next_to_the_experiments(mini: Mini) -> None:
    folder = mini.root / "corpus"  # experiments_dir.parent / "corpus"
    with TestClient(create_app(mini.data_dir, mini.experiments_dir)) as none:
        assert state(none)["example"] == {"available": False, "n_files": 0}
    folder.mkdir()
    (folder / "note.md").write_text(COFFEE, encoding="utf-8")
    with TestClient(create_app(mini.data_dir, mini.experiments_dir)) as found:
        assert state(found)["example"] == {"available": True, "n_files": 1}


@pytest.mark.parametrize("folder", [None, "missing"])
def test_without_examples_my_files_are_the_source(mini: Mini, folder: str | None) -> None:
    examples = None if folder is None else mini.root / folder
    with make_client(mini, examples) as client:
        first = state(client)
        assert first["source"] == "mine" and first["status"] == "empty"
        assert not first["example"]["available"]
        refused(client.post("/studio/settings", json={"source": "example"}), 409, "NO_EXAMPLE")


# -- refusals --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "encoded",
    [
        "..%2Fx.md",
        "..%5Cx.md",
        "a/b.md",
        "a%2Fb.md",
        "%2Fetc%2Fx.md",
        "C:x.md",
        "C%3A%5Cx.md",
        "x.md%3Astream.md",
        ".hidden.md",
        "%2E%2E",
        "CON.md",
        "con.txt",
        "Lpt1.notes.md",
        "NUL%20.md",
        "trailing.md.",
        "trailing.md%20",
        "%20leading.md",
        "a%00.md",
        "a%09b.md",
        "what%3F.md",
        "가" * 100 + ".md",
    ],
)
def test_unsafe_names_are_refused(mine: TestClient, mini: Mini, encoded: str) -> None:
    before = sorted(p for p in mini.root.rglob("*.md"))
    refused(mine.put(f"/studio/files/{encoded}", content=b"text"), 400, "BAD_NAME")
    refused(mine.delete(f"/studio/files/{encoded}"), 400, "BAD_NAME")
    assert sorted(p for p in mini.root.rglob("*.md")) == before
    assert state(mine)["files"] == []


def test_a_newline_in_a_name_never_reaches_the_library(mine: TestClient, library: Path) -> None:
    # The router's path pattern does not match a newline, so this one is a plain 404.
    assert mine.put("/studio/files/a%0Ab.md", content=b"text").status_code == 404
    assert list(library.iterdir()) == []


def test_delete_cannot_reach_outside_the_library(mine: TestClient, library: Path) -> None:
    outside = library.parent / "keep.md"
    outside.write_text("keep", encoding="utf-8")
    refused(mine.delete("/studio/files/..%2Fkeep.md"), 400, "BAD_NAME")
    assert outside.exists()


@pytest.mark.parametrize("name", ["run.exe", "note.docx", "noext", "x.md.zip"])
def test_wrong_extension(mine: TestClient, name: str) -> None:
    refused(put(mine, name, "text"), 400, "UNSUPPORTED_TYPE")


def test_korean_spaces_upper_case_and_nfd_names_are_accepted(
    mine: TestClient, library: Path
) -> None:
    assert put(mine, unicodedata.normalize("NFD", "한글 이름.MD"), COFFEE).status_code == 200
    assert [f["name"] for f in state(mine)["files"]] == ["한글 이름.MD"]
    assert [p.name for p in library.iterdir()] == ["한글 이름.MD"]
    assert put(mine, "아주 긴 " + "이름 " * 20 + "끝.md", COFFEE).status_code == 200
    assert mine.post("/studio/prepare").status_code == 200


def test_oversized_body_is_refused_and_leaves_nothing(
    mine: TestClient, library: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(studio, "MAX_FILE_BYTES", 100)
    assert put(mine, "ok.md", b"a" * 100).status_code == 200
    refused(put(mine, "big.md", b"a" * 101), 413, "FILE_TOO_LARGE")

    def chunks() -> Iterator[bytes]:  # no Content-Length: the limit applies while reading
        for _ in range(50):
            yield b"a" * 30

    refused(mine.put("/studio/files/big.md", content=chunks()), 413, "FILE_TOO_LARGE")
    refused(put(mine, "ok.md", b"b" * 101), 413, "FILE_TOO_LARGE")
    assert [p.name for p in library.iterdir()] == ["ok.md"]
    assert (library / "ok.md").read_bytes() == b"a" * 100


def test_too_many_files(mine: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(studio, "MAX_FILES", 2)
    assert put(mine, "a.md", COFFEE).status_code == 200
    assert put(mine, "b.md", GARDEN).status_code == 200
    refused(put(mine, "c.md", COFFEE), 409, "TOO_MANY_FILES")
    assert put(mine, "a.md", GARDEN).status_code == 200  # replacing is not one more file
    assert len(state(mine)["files"]) == 2


@pytest.mark.parametrize(
    "body",
    ["한글".encode("cp949"), b"\xff\xfea\x00", b"abc\x00def", "가".encode()[:2]],
    ids=["cp949", "utf-16", "nul", "cut"],
)
def test_text_that_is_not_utf8(mine: TestClient, library: Path, body: bytes) -> None:
    assert "메모.txt" in refused(put(mine, "메모.txt", body), 400, "NOT_UTF8")
    assert list(library.iterdir()) == []


def test_utf8_split_across_chunks_is_accepted(mine: TestClient, library: Path) -> None:
    data = ("\ufeff" + COFFEE).encode("utf-8")
    pieces = (data[i : i + 1] for i in range(len(data)))
    assert mine.put("/studio/files/split.md", content=pieces).status_code == 200
    assert (library / "split.md").read_bytes() == data


@pytest.mark.parametrize("body", [b"hello", b"", b"%PD"])
def test_fake_pdf(mine: TestClient, library: Path, body: bytes) -> None:
    assert "가짜.pdf" in refused(put(mine, "가짜.pdf", body), 400, "NOT_PDF")
    assert list(library.iterdir()) == []


def test_damaged_pdf_fails_preparation_naming_the_file(mine: TestClient) -> None:
    put(mine, "ok.md", COFFEE)
    assert put(mine, "깨진.pdf", b"%PDF-1.7 broken").status_code == 200
    message = refused(mine.post("/studio/prepare"), 409, "PREPARE_FAILED")
    assert "깨진.pdf" in message
    assert state(mine)["status"] == "needs_prepare"
    mine.delete(f"/studio/files/{quote('깨진.pdf')}")
    assert mine.post("/studio/prepare").status_code == 200


def test_files_without_any_text(mine: TestClient) -> None:
    put(mine, "빈.md", "")
    message = refused(mine.post("/studio/prepare"), 409, "PREPARE_FAILED")
    assert "글" in message


def test_prepare_without_files(mine: TestClient) -> None:
    refused(mine.post("/studio/prepare"), 409, "NO_FILES")


def test_second_prepare_while_busy(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    started, release = threading.Event(), threading.Event()
    real = studio.run_experiment

    def slow(*args: Any, **kwargs: Any) -> Any:
        started.set()
        assert release.wait(30)
        return real(*args, **kwargs)

    monkeypatch.setattr(studio, "run_experiment", slow)
    results: list[Response] = []
    worker = threading.Thread(target=lambda: results.append(client.post("/studio/prepare")))
    worker.start()
    try:
        assert started.wait(30)
        assert state(client)["status"] == "busy"
        refused(client.post("/studio/prepare"), 409, "BUSY")
        refused(ask(client, "재현율"), 409, "NOT_READY")
    finally:
        release.set()
        worker.join(60)
    assert results[0].status_code == 200
    assert state(client)["status"] == "ready"


@pytest.mark.parametrize("body", [{"query": ""}, {"query": "   "}, {"query": "가" * 2001}, {}])
def test_bad_questions(client: TestClient, body: dict[str, str]) -> None:
    refused(client.post("/studio/ask", json=body), 422, "INVALID_REQUEST")


def test_ask_before_prepare(client: TestClient) -> None:
    refused(ask(client, "재현율"), 409, "NOT_READY")


@pytest.mark.parametrize(
    "body", [{"source": "web"}, {"method": "bm25"}, {"top_k": 3}, {"source": 1}]
)
def test_bad_settings(client: TestClient, body: dict[str, Any]) -> None:
    refused(client.post("/studio/settings", json=body), 422, "INVALID_REQUEST")
    assert state(client)["method"] == "keyword"


def test_a_question_without_matching_evidence(mine: TestClient) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    mine.post("/studio/prepare")
    result = ask(mine, "zzzz qqqq").json()
    assert result["evidence"] == [] and result["answer"]["abstained"]


def test_foreign_origin_and_host_are_refused(client: TestClient, library: Path) -> None:
    for headers in ({"origin": "https://evil.example"}, {"origin": "null"}):
        for method, path in (
            ("GET", "/studio/state"),
            ("POST", "/studio/prepare"),
            ("PUT", "/studio/files/a.md"),
            ("DELETE", "/studio/files/a.md"),
            ("GET", "/"),
        ):
            response = client.request(method, path, headers=headers)
            assert response.status_code == 403
            assert response.json()["error"]["code"] == "FORBIDDEN_ORIGIN"
    rebound = client.get("/studio/state", headers={"host": "evil.example"})
    assert rebound.status_code == 403
    assert list(library.iterdir()) == []


def test_same_origin_browser_requests_pass(client: TestClient) -> None:
    headers = {"host": "127.0.0.1:8590", "origin": "http://127.0.0.1:8590"}
    assert client.get("/studio/state", headers=headers).status_code == 200
    assert client.post("/studio/prepare", headers=headers).status_code == 200
    assert client.put("/studio/files/a.md", content=b"a b", headers=headers).status_code == 200
    assert client.delete("/studio/files/a.md", headers=headers).status_code == 200


# -- the screen ------------------------------------------------------------------------------------


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    folder = tmp_path / "web"
    folder.mkdir()
    monkeypatch.setattr(studio, "WEB_DIR", folder)
    return folder


def test_screen_files_and_headers(client: TestClient, web: Path) -> None:
    (web / "index.html").write_text("<!doctype html><title>lab</title>", encoding="utf-8")
    (web / "app.js").write_text("'use strict';", encoding="utf-8")
    (web / "style.css").write_text("body{}", encoding="utf-8")
    (web / "secret.txt").write_text("no", encoding="utf-8")
    for path, content_type in (
        ("/", "text/html"),
        ("/assets/app.js", "text/javascript"),
        ("/assets/style.css", "text/css"),
    ):
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers["content-type"] == f"{content_type}; charset=utf-8"
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["content-security-policy"] == (
            "default-src 'self'; frame-ancestors 'none'"
        )
    for path in ("/assets/secret.txt", "/assets/index.html", "/assets/..%2Fapp.js"):
        refused(client.get(path), 404, "NOT_FOUND")


def test_missing_page_is_a_404(client: TestClient, web: Path) -> None:
    refused(client.get("/"), 404, "NOT_FOUND")
    refused(client.get("/assets/app.js"), 404, "NOT_FOUND")


def test_the_shipped_screen_is_served_and_loads_nothing_from_elsewhere(client: TestClient) -> None:
    """The real files of the package (the tests above use stand-ins)."""
    page = client.get("/")
    assert (
        page.status_code == 200 and "default-src 'self'" in page.headers["content-security-policy"]
    )
    assert 'lang="ko"' in page.text
    script = client.get("/assets/app.js")
    style = client.get("/assets/style.css")
    assert script.status_code == 200 and style.status_code == 200
    assert client.get("/favicon.ico").status_code == 204
    for text in (page.text, script.text, style.text):
        assert "http://" not in text and "https://" not in text and "//cdn" not in text
    # Passages and file names are untrusted text: the page must never parse them as HTML, and
    # the policy forbids inline script, inline style and inline handlers.
    for banned in ("innerHTML", "insertAdjacentHTML", "document.write", "eval("):
        assert banned not in script.text
    assert "<script>" not in page.text and " style=" not in page.text
    assert " onclick=" not in page.text
    # Every /studio path the page calls exists on the server.
    for path in ("/studio/state", "/studio/settings", "/studio/files/", "/studio/prepare"):
        assert path in script.text
    assert "/studio/ask" in script.text

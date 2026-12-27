"""The lab screen's API through FastAPI's test client, with real stages behind it."""

from __future__ import annotations

import ast
import hashlib
import os
import posixpath
import re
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

from .conftest import CORPUS, LOCAL, Mini

COFFEE = "# 커피\n\n## 추출\n\n에스프레소는 높은 압력으로 짧은 시간에 커피를 추출한다.\n"
GARDEN = "# 화분\n\n## 물 주기\n\n선인장은 흙이 완전히 마른 뒤에 물을 주어야 뿌리가 썩지 않는다.\n"
COFFEE_NAME = "커피 노트.md"
GARDEN_NAME = "화분.md"


def make_client(mini: Mini, examples: Path | None) -> TestClient:
    return TestClient(create_app(mini.data_dir, mini.experiments_dir, examples), base_url=LOCAL)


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
    assert set(error) - {"file"} == {"code", "message"} and error["code"] == code
    message: str = error["message"]
    assert any("가" <= c <= "힣" for c in message), message
    assert "Traceback" not in message and "Error" not in message, message
    assert "`" not in message, message  # the page shows the text as it is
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
        "낱말 세기",
        "낱말 찾아보기 만들기",
    ]
    assert not any(s["reused"] for s in body["steps"])
    assert all(s["seconds"] >= 0 for s in body["steps"])
    assert body["state"]["status"] == "ready"
    assert body["state"]["prepared"] == {"n_documents": 2, "n_chunks": 2, "skipped": []}
    assert state(client) == body["state"]
    again = client.post("/studio/prepare").json()
    assert all(s["reused"] for s in again["steps"])

    result = ask(client, "선인장 물은 언제 주나?").json()
    assert result["seconds"] >= 0 and not result["answer"]["abstained"]
    assert "선인장" in result["answer"]["text"]
    # the passage as plain text (no "[1]" markers), and which evidence it was taken from
    assert "[" not in result["answer"]["text"] and result["answer"]["from"] == 1
    assert result["answer"]["text"] in " ".join(result["evidence"][0]["text"].split())
    assert result["answer"]["missing_words"] == []
    assert set(result["answer"]) == {"text", "abstained", "from", "missing_words"}
    top = result["evidence"][0]
    assert top["file"] == GARDEN_NAME and top["rank"] == 1 and top["cited"]
    assert top["section"] == "화분" and "선인장" in top["text"]
    assert set(top) == {"rank", "file", "section", "text", "cited"}

    # a question about something the files never mention is declined, and the words are named
    other = ask(client, "Pinecone 요금제는 얼마인가요?").json()["answer"]
    assert other["abstained"] and other["from"] is None
    assert other["missing_words"] == ["Pinecone", "요금제는"]
    many = ask(client, "서울 부산 대구 인천 광주 대전 울산 날씨").json()["answer"]
    assert many["abstained"] and len(many["missing_words"]) == 5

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
    assert first["example"] == {
        "available": True,
        "n_files": len(CORPUS),
        "files": sorted(CORPUS),
    }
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
        ("meaning", ["비슷한 내용 살피기", "내용 찾아보기 만들기"]),
        (
            "both",
            ["낱말 세기", "비슷한 내용 살피기", "낱말 찾아보기 만들기", "내용 찾아보기 만들기"],
        ),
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
    with TestClient(create_app(mini.data_dir, mini.experiments_dir), base_url=LOCAL) as none:
        assert state(none)["example"] == {"available": False, "n_files": 0, "files": []}
    folder.mkdir()
    (folder / "note.md").write_text(COFFEE, encoding="utf-8")
    with TestClient(create_app(mini.data_dir, mini.experiments_dir), base_url=LOCAL) as found:
        assert state(found)["example"] == {
            "available": True,
            "n_files": 1,
            "files": ["note.md"],
        }
    easy = mini.root / "easy"  # the easy texts come before the study notes
    easy.mkdir()
    (easy / "쉬운 글.txt").write_text(COFFEE, encoding="utf-8")
    with TestClient(create_app(mini.data_dir, mini.experiments_dir), base_url=LOCAL) as both:
        assert state(both)["example"]["files"] == ["쉬운 글.txt"]
        assert both.get("/studio/examples").json() == {
            "files": [{"name": "쉬운 글.txt", "text": COFFEE}]
        }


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
    [
        b"abc\x00def",
        "가나다라마".encode()[:-1],
        b"\x89PNG\r\n\x1a\n\x00\x00",
        b"\xff\xfea",
        "한글".encode("cp949") + b"\xff\xff",
        "한글".encode("cp949") + b"\x01",
    ],
    ids=["nul", "damaged utf-8", "picture", "damaged utf-16", "damaged cp949", "control"],
)
def test_text_that_cannot_be_read(mine: TestClient, library: Path, body: bytes) -> None:
    message = refused(put(mine, "메모.txt", body), 400, "NOT_UTF8")
    assert "메모.txt" in message and "메모장" in message
    assert list(library.iterdir()) == []


@pytest.mark.parametrize("encoding", ["cp949", "utf-16", "utf-16-be"])
def test_older_korean_text_file_is_kept_as_utf8(
    mine: TestClient, library: Path, encoding: str
) -> None:
    """A file saved by an older Notepad is not UTF-8. It is taken as it is and can be asked."""
    body = COFFEE.encode(encoding)
    if encoding == "utf-16-be":
        body = b"\xfe\xff" + body
    assert put(mine, "옛 메모.txt", body).status_code == 200
    assert (library / "옛 메모.txt").read_text(encoding="utf-8-sig") == COFFEE
    assert mine.post("/studio/prepare", json={}).status_code == 200
    assert state(mine)["prepared"]["n_documents"] == 1


@pytest.mark.parametrize(
    "text, encoding",
    [
        ("It’s the bank’s turn.", "cp1252"),
        ("He said “yes”and left.", "cp1252"),
        ("中国是一个发展中国家，经济发展很快。", "gb2312"),
        ("谢谢你的帮助", "gb2312"),
        ("今日はとてもいい天気ですから、一緒に公園へ散歩に行きましょう。", "euc_jp"),
        ("ありがとうございます", "euc_jp"),
        ("今日はいい天気ですね。", "shift_jis"),
    ],
    ids=["apostrophes", "quotes", "chinese", "short chinese", "euc-jp", "kana", "shift-jis"],
)
def test_text_in_a_foreign_encoding_is_not_read_as_korean(
    mine: TestClient, library: Path, text: str, encoding: str
) -> None:
    body = text.encode(encoding)
    body.decode("cp949")  # decodes without an error: only the content gives it away
    refused(put(mine, "메모.txt", body), 400, "NOT_UTF8")
    assert list(library.iterdir()) == []


@pytest.mark.parametrize(
    "text",
    [
        "大韓民國의 수도는 ‘서울’이다. “한강”은 서울을 지난다 … ㈜한빛 → 3층 ㅋㅋ\n",
        "커피 원두",  # a memo of a few words is Korean too
        "우유\n달걀\n",
        "병원 예약 3월",
        "TODO: 빨래",
        "ㅋㅋㅋ 진짜 웃기다",
    ],
)
def test_korean_cp949_text_is_accepted(mine: TestClient, library: Path, text: str) -> None:
    assert put(mine, "메모.txt", text.encode("cp949")).status_code == 200
    assert (library / "메모.txt").read_bytes() == text.encode("utf-8")


def test_other_encoding_is_cut_off_at_the_size_limit(
    mine: TestClient, library: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The limit is for the file as it is, not for the larger UTF-8 copy the lab keeps."""
    text = "한글" * 40
    body = text.encode("cp949")  # 160 bytes, 240 as UTF-8
    monkeypatch.setattr(studio, "MAX_FILE_BYTES", 200)
    assert put(mine, "메모.txt", body).status_code == 200
    assert (library / "메모.txt").read_bytes() == text.encode("utf-8")
    refused(put(mine, "큰 메모.txt", ("한글" * 51).encode("cp949")), 413, "FILE_TOO_LARGE")
    assert [p.name for p in library.iterdir()] == ["메모.txt"]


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
    assert "깨진.pdf" in message and "'자료' 화면" in message and "'빼기'" in message
    # The simulation prepares the texts as well, so it says the same.
    simulated = mine.post("/studio/simulate/search", json={})
    assert refused(simulated, 409, "PREPARE_FAILED") == message
    # Both name the file on its own, for the list to mark it.
    for answer in (mine.post("/studio/prepare"), simulated):
        assert answer.json()["error"]["file"] == "깨진.pdf"
    assert state(mine)["status"] == "needs_prepare"
    mine.delete(f"/studio/files/{quote('깨진.pdf')}")
    assert mine.post("/studio/prepare").status_code == 200


def test_files_without_any_text(mine: TestClient) -> None:
    put(mine, "빈.md", "")
    response = mine.post("/studio/prepare")
    assert "글" in refused(response, 409, "PREPARE_FAILED")
    assert "file" not in response.json()["error"]  # no single file is to blame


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


# -- two tabs --------------------------------------------------------------------------------------


CHANGED = (
    "다른 창에서 자료나 찾는 방법이 바뀌었습니다. 화면을 지금 상태에 맞췄으니 이어서 진행해 주세요."
)


@pytest.mark.parametrize("stale", [{"source": "mine"}, {"method": "both"}])
def test_a_stale_tab_is_told_instead_of_answered(client: TestClient, stale: dict[str, str]) -> None:
    refused_prepare = client.post("/studio/prepare", json=stale)
    assert refused(refused_prepare, 409, "CHANGED") == CHANGED
    assert state(client)["status"] == "needs_prepare"  # nothing was prepared
    current = {"source": "example", "method": "keyword"}
    assert client.post("/studio/prepare", json=current).status_code == 200
    body = {"query": "재현율", **stale}
    assert refused(client.post("/studio/ask", json=body), 409, "CHANGED") == CHANGED
    assert client.post("/studio/ask", json={"query": "재현율", **current}).status_code == 200
    assert client.post("/studio/prepare").status_code == 200  # no body still works
    assert client.post("/studio/prepare", json={}).status_code == 200


def test_a_tab_showing_other_files_is_told_instead_of_answered(mine: TestClient) -> None:
    """Two windows on "내 자료": the other one removed a file and added another. The first still
    lists the old files; its question must not be answered from the new ones."""
    put(mine, COFFEE_NAME, COFFEE)
    shown = mine.post("/studio/prepare").json()["state"]
    seen = {"source": "mine", "method": "keyword", "revision": shown["revision"]}
    assert shown["status"] == "ready"
    assert mine.post("/studio/ask", json={"query": "에스프레소", **seen}).status_code == 200
    assert state(mine)["revision"] == shown["revision"]  # asking and reading change nothing

    mine.delete(f"/studio/files/{quote(COFFEE_NAME)}")  # the other window
    put(mine, GARDEN_NAME, GARDEN)
    now = mine.post("/studio/prepare").json()["state"]
    assert now["status"] == "ready" and now["revision"] != shown["revision"]

    stale = mine.post("/studio/ask", json={"query": "선인장", **seen})
    assert refused(stale, 409, "CHANGED") == CHANGED
    assert refused(mine.post("/studio/prepare", json=seen), 409, "CHANGED") == CHANGED
    fresh = {**seen, "revision": now["revision"]}
    answered = mine.post("/studio/ask", json={"query": "선인장", **fresh}).json()
    assert answered["evidence"][0]["file"] == GARDEN_NAME

    # A file replaced by one of the same length is another revision too.
    put(mine, GARDEN_NAME, GARDEN.replace("선인장", "다육이"))
    assert state(mine)["revision"] != now["revision"]
    assert refused(mine.post("/studio/ask", json={"query": "선인장", **fresh}), 409, "CHANGED")
    # Preparing does not change what is shown, only whether it can be asked.
    before = state(mine)["revision"]
    assert mine.post("/studio/prepare").json()["state"]["revision"] == before


@pytest.mark.parametrize("body", [{"source": "web"}, {"top_k": 3}])
def test_bad_prepare_body(client: TestClient, body: dict[str, Any]) -> None:
    refused(client.post("/studio/prepare", json=body), 422, "INVALID_REQUEST")
    assert state(client)["status"] == "needs_prepare"


# -- remembered digests ----------------------------------------------------------------------------


def rewrite(path: Path, text: str, mtime_ns: int) -> None:
    path.write_bytes(text.encode("utf-8"))
    os.utime(path, ns=(mtime_ns, mtime_ns))


def test_an_outside_edit_is_noticed_by_its_size_or_time(mine: TestClient, library: Path) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    mine.post("/studio/prepare")
    path = library / COFFEE_NAME
    mtime = path.stat().st_mtime_ns
    assert state(mine)["status"] == "ready"

    rewrite(path, COFFEE + "덧붙임\n", mtime)  # another size, same time
    assert state(mine)["status"] == "needs_prepare"
    mine.post("/studio/prepare")
    mtime = path.stat().st_mtime_ns
    rewrite(path, COFFEE + "바꿈말\n", mtime + 1_000_000_000)  # same size, another time
    assert state(mine)["status"] == "needs_prepare"


def test_same_size_and_time_is_noticed_at_the_next_prepare(mine: TestClient, library: Path) -> None:
    """The one edit that is not noticed at once: files are not re-read on every request, so new
    content of the same length with the old modification time goes unseen until a prepare."""
    put(mine, "메모.txt", "선인장은 물을 적게 준다.")
    mine.post("/studio/prepare")
    path = library / "메모.txt"
    assert state(mine)["status"] == "ready"
    rewrite(path, "고양이는 잠을 많이 잔다.", path.stat().st_mtime_ns)
    assert path.stat().st_size == len("선인장은 물을 적게 준다.".encode())
    assert state(mine)["status"] == "ready"

    body = mine.post("/studio/prepare").json()
    assert not body["steps"][0]["reused"] and body["state"]["status"] == "ready"
    assert "고양이" in ask(mine, "고양이 잠").json()["evidence"][0]["text"]


def test_a_removed_file_is_not_remembered(mine: TestClient, library: Path) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    put(mine, "메모.txt", "선인장은 물을 적게 준다.")
    mine.post("/studio/prepare")
    path = library / "메모.txt"
    mtime = path.stat().st_mtime_ns
    path.unlink()
    assert state(mine)["status"] == "needs_prepare"  # this scan drops the entry
    rewrite(path, "고양이는 잠을 많이 잔다.", mtime)
    assert state(mine)["status"] == "needs_prepare"  # read again, so seen as other content


# -- what the library holds ------------------------------------------------------------------------


def link_folder(link: Path, target: Path) -> None:
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


def test_nothing_below_the_library_is_indexed(
    mine: TestClient, library: Path, tmp_path: Path
) -> None:
    (library / "sub" / "deeper").mkdir(parents=True)
    (library / "sub" / "below.md").write_text(GARDEN, encoding="utf-8")
    (library / "sub" / "deeper" / "below.md").write_text(GARDEN, encoding="utf-8")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "linked.md").write_text(GARDEN, encoding="utf-8")
    link_folder(library / "link.md", elsewhere)

    assert state(mine)["status"] == "empty" and state(mine)["files"] == []
    refused(mine.post("/studio/prepare"), 409, "NO_FILES")
    put(mine, COFFEE_NAME, COFFEE)
    body = mine.post("/studio/prepare").json()
    assert body["state"]["prepared"]["n_documents"] == 1
    evidence = ask(mine, "선인장 에스프레소 커피 물").json()["evidence"]
    assert {e["file"] for e in evidence} == {COFFEE_NAME}


def test_example_sub_folders_are_still_indexed(client: TestClient, examples: Path) -> None:
    (examples / "sub").mkdir()
    (examples / "sub" / "garden.md").write_text(GARDEN, encoding="utf-8")
    body = client.post("/studio/prepare").json()
    assert body["state"]["prepared"]["n_documents"] == len(CORPUS) + 1
    assert ask(client, "선인장 물").json()["evidence"][0]["file"] == "sub/garden.md"


def names_in(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir())


def test_the_first_spelling_of_a_name_survives_a_replacement(
    mine: TestClient, library: Path
) -> None:
    put(mine, "Note.md", COFFEE)
    assert put(mine, "note.MD", GARDEN).status_code == 200
    assert names_in(library) == ["Note.md"]
    assert (library / "Note.md").read_text(encoding="utf-8") == GARDEN


def test_a_hand_placed_nfd_name_can_be_replaced_and_removed(
    mine: TestClient, library: Path
) -> None:
    nfd = unicodedata.normalize("NFD", "한글.md")
    (library / nfd).write_text(COFFEE, encoding="utf-8")
    assert [f["name"] for f in state(mine)["files"]] == [nfd]
    assert put(mine, "한글.md", GARDEN).status_code == 200
    assert names_in(library) == [nfd]
    assert mine.delete(f"/studio/files/{quote(nfd)}").status_code == 200
    assert names_in(library) == []
    refused(mine.delete(f"/studio/files/{quote(nfd)}"), 404, "NOT_FOUND")


def test_a_short_name_does_not_reach_another_file(mine: TestClient, library: Path) -> None:
    long_name = "longfilename-abcdefgh.md"
    put(mine, long_name, COFFEE)
    if not (library / "LONGFI~1.MD").exists():
        pytest.skip("this file system has no 8.3 short names")
    refused(put(mine, "LONGFI~1.MD", GARDEN), 400, "BAD_NAME")
    refused(mine.delete("/studio/files/LONGFI~1.MD"), 404, "NOT_FOUND")
    assert names_in(library) == [long_name]
    assert (library / long_name).read_text(encoding="utf-8") == COFFEE


# -- a file in use ---------------------------------------------------------------------------------


def test_simultaneous_uploads_of_one_name(mine: TestClient, library: Path) -> None:
    put(mine, "a.md", COFFEE)
    mine.post("/studio/prepare")
    data = (COFFEE * 2000).encode("utf-8")

    def upload(responses: list[Response]) -> None:
        responses.append(put(mine, "a.md", data))

    for _ in range(3):
        responses: list[Response] = []
        threads = [threading.Thread(target=upload, args=(responses,)) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        assert [r.status_code for r in responses] == [200] * 8, [r.text for r in responses]
    assert names_in(library) == ["a.md"]


@pytest.mark.skipif(os.name != "nt", reason="only Windows refuses to replace an open file")
def test_a_file_read_for_a_moment_is_still_replaced(mine: TestClient, library: Path) -> None:
    put(mine, "a.md", COFFEE)
    reader = (library / "a.md").open("rb")
    timer = threading.Timer(0.3, reader.close)
    timer.start()
    try:
        assert put(mine, "a.md", GARDEN).status_code == 200
    finally:
        timer.join()
        reader.close()
    assert (library / "a.md").read_text(encoding="utf-8") == GARDEN


@pytest.mark.skipif(os.name != "nt", reason="only Windows refuses to replace an open file")
def test_a_file_that_stays_open_is_reported_as_in_use(mine: TestClient, library: Path) -> None:
    put(mine, "a.md", COFFEE)
    with (library / "a.md").open("rb"):
        message = refused(put(mine, "a.md", GARDEN), 409, "FILE_PROBLEM")
    assert "사용" in message and "다시" in message and "이름" not in message
    assert names_in(library) == ["a.md"]  # no temporary file is left


# -- wording ---------------------------------------------------------------------------------------


def test_no_korean_message_has_a_backtick() -> None:
    tree = ast.parse(Path(studio.__file__).read_text(encoding="utf-8"))
    texts = [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]
    korean = [t for t in texts if any("가" <= c <= "힣" for c in t)]
    assert korean and not [t for t in korean if "`" in t]


# -- files without text ----------------------------------------------------------------------------


def test_files_without_text_are_named(mine: TestClient, mini: Mini, examples: Path) -> None:
    put(mine, COFFEE_NAME, COFFEE)
    assert mine.post("/studio/prepare").json()["state"]["prepared"]["skipped"] == []
    put(mine, "빈 파일.md", "")
    put(mine, "공백.txt", "  \n\n ")
    prepared = mine.post("/studio/prepare").json()["state"]["prepared"]
    assert prepared["n_documents"] == 1
    assert prepared["skipped"] == ["공백.txt", "빈 파일.md"]
    with make_client(mini, examples) as restarted:  # read back from the stored output
        assert state(restarted)["prepared"]["skipped"] == ["공백.txt", "빈 파일.md"]


def test_skipped_example_files_are_relative_paths(client: TestClient, examples: Path) -> None:
    (examples / "sub").mkdir()
    (examples / "sub" / "empty.md").write_text("", encoding="utf-8")
    prepared = client.post("/studio/prepare").json()["state"]["prepared"]
    assert prepared["skipped"] == ["sub/empty.md"]


# -- launchers -------------------------------------------------------------------------------------


def test_the_batch_launcher_is_safe_for_cmd() -> None:
    data = (Path(__file__).resolve().parent.parent / "start-lab.bat").read_bytes()
    assert not data.startswith(b"\xef\xbb\xbf")  # a BOM breaks the first line
    assert data.count(b"\n") == data.count(b"\r\n")
    lines = data.decode("utf-8").split("\r\n")
    assert lines[:2] == ["@echo off", "chcp 65001 >nul"]
    for line in lines:
        if any("가" <= c <= "힣" for c in line):
            assert line.startswith("echo ") and not set(line) & set("()!%&|<>^"), line
    assert any(line.endswith("serve %*") for line in lines)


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
    assert client.get("/favicon.ico").status_code == 204
    own: dict[str, str] = {}  # what we wrote, without the library in vendor/
    for path in sorted(studio.WEB_DIR.rglob("*")):
        name = path.relative_to(studio.WEB_DIR).as_posix()
        if path.suffix in (".js", ".css"):
            response = client.get(f"/assets/{name}")
            assert response.status_code == 200, name
            assert response.headers["cache-control"] == "no-cache", name
            if not name.startswith("vendor/"):
                own[name] = response.text
    assert {"app.js", "style.css", "sim/sim.js", "sim/sim.css", "sim/text.js"} <= set(own)
    for name, text in {"index.html": page.text, **own}.items():
        for address in ("http://", "https://", "//cdn", "@import", "url("):
            assert address not in text, (name, address)
        # Passages and file names are untrusted text: the page must never parse them as HTML,
        # and the policy forbids inline script, inline style and inline handlers.
        for banned in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("):
            assert banned not in text, (name, banned)
    assert "<script>" not in page.text and " style=" not in page.text
    assert " onclick=" not in page.text


def test_every_address_of_the_screen_exists(client: TestClient) -> None:
    """What the scripts import and ask for is there: a typing mistake would only show when
    somebody opens that very scene."""
    routes = client.get("/openapi.json").json()["paths"]
    scripts = {
        path: path.read_text(encoding="utf-8")
        for path in studio.WEB_DIR.rglob("*.js")
        if "vendor" not in path.relative_to(studio.WEB_DIR).parts
    }
    asked = {found for text in scripts.values() for found in re.findall(r"/studio/[a-z/]+", text)}
    assert {"/studio/simulate/search", "/studio/simulate/learning"} <= asked
    for path in asked:
        assert path in routes or f"{path}{{name}}" in routes, path
    for file, text in scripts.items():
        folder = file.parent.relative_to(studio.WEB_DIR).as_posix()
        for wanted in re.findall(r"/assets/([\w./-]+\.(?:js|css))", text):
            assert client.get(f"/assets/{wanted}").status_code == 200, (file.name, wanted)
        for wanted in re.findall(r'from "(\.[^"]+)"', text) + re.findall(r'"(play-\w+\.js)"', text):
            path = posixpath.normpath(f"{folder}/{wanted}")
            assert client.get(f"/assets/{path}").status_code == 200, (file.name, wanted)
        for names, wanted in re.findall(r'import \{([^}]+)\} from "([^"]+)"', text):
            exports = r"^export (?:async )?(?:const|class|function\*?) (\w+)"
            offered = re.findall(exports, scripts[(file.parent / wanted).resolve()], re.MULTILINE)
            missing = {name.strip() for name in names.split(",")} - {"", *offered}
            assert not missing, (file.name, wanted, missing)


def test_the_bundled_library_is_the_published_one() -> None:
    """vendor/three is an unmodified copy; its README names the version and the checksums."""
    folder = studio.WEB_DIR / "vendor" / "three"
    note = (folder / "README.md").read_text(encoding="utf-8")
    listed = dict(re.findall(r"\| `([\w.]+)` \| `([0-9a-f]{64})` \|", note))
    assert set(listed) == {path.name for path in folder.glob("*.js")}
    for name, sha256 in listed.items():
        assert hashlib.sha256((folder / name).read_bytes()).hexdigest() == sha256, name
    assert "MIT" in (folder / "LICENSE").read_text(encoding="utf-8")


# --- the guide ---

PRACTICE = Path(__file__).resolve().parents[1] / "examples" / "practice" / "고양이 노트.txt"


@pytest.mark.parametrize("method", ["keyword", "meaning", "both"])
def test_the_walk_through_of_the_guide(mine: TestClient, method: str) -> None:
    """GUIDE.md walks a first-time user through these questions on the practice file. What it
    promises must happen, whichever way of finding is chosen."""
    assert put(mine, PRACTICE.name, PRACTICE.read_bytes()).status_code == 200
    mine.post("/studio/settings", json={"method": method})
    assert mine.post("/studio/prepare", json={}).status_code == 200

    def answer(query: str) -> dict[str, Any]:
        response = ask(mine, query)
        assert response.status_code == 200, response.text
        shown: dict[str, Any] = response.json()["answer"]
        return shown

    found = answer("나비는 아침에 무엇을 먹나요?")
    assert found["text"] == "나비는 아침 7시에 참치 캔을 먹는다." and found["from"] == 1
    for casual in ("나비는 아침에 뭐 먹어?", "안녕하세요. 나비는 아침에 뭘 먹나요?"):
        same = answer(casual)  # "말투는 편하게 해도 됩니다"
        assert same["text"] == found["text"] and same["missing_words"] == [], casual

    other_word = answer("밥은 언제 줘요?")  # the file says 사료, not 밥
    assert other_word["abstained"] and other_word["missing_words"] == ["밥은"]
    reworded = answer("사료는 언제 먹나요?")
    assert reworded["text"] == "저녁 6시에는 건식 사료를 먹는다."

    partly = answer("고양이에게 위험한 음식은 뭐야?")  # 음식 is not in the file, the rest is
    assert partly["text"] == "초콜릿과 양파는 고양이에게 위험해서 절대 주지 않는다."
    assert not partly["abstained"] and partly["missing_words"] == ["음식은"]

    not_there = answer("목욕은 언제 시켜?")  # nothing of the question is in the file
    assert not_there["abstained"] and not_there["missing_words"] == ["목욕은"]
    off_topic = answer("오늘 날씨 어때?")
    assert off_topic["abstained"] and off_topic["missing_words"] == ["오늘", "날씨"]
    # one word is there (나비), one is not: the nearest part is shown and the word is named
    half = answer("나비의 몸무게는 얼마인가요?")
    assert not half["abstained"] and half["missing_words"] == ["몸무게는"]
    assert half["text"] == "나비는 아침 7시에 참치 캔을 먹는다."

    # chapter 8 of the guide: what the computer cannot do yet, and how to ask instead
    asleep = answer("어디서 자?")  # the file says "낮잠을 잔다"
    assert asleep["abstained"] and asleep["missing_words"] == []
    assert (
        answer("낮잠은 어디서 자나요?")["text"] == "높은 곳을 좋아해서 창가 선반에서 낮잠을 잔다."
    )
    assert answer("놀이")["text"] == "놀이는 저녁을 먹기 전에 15분 정도 한다."  # not the label

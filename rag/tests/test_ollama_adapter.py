"""Ollama client against a fake local HTTP server.

This checks the request/response contract the client relies on. It does NOT prove the client
works with a real Ollama server (none is installed on the development machine).
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from aibw_rag.adapters.ollama import OllamaClient
from aibw_rag.core.errors import ConfigError, DataError


class _Fake(BaseHTTPRequestHandler):
    requests: list[tuple[str, dict[str, Any]]] = []
    mode = "ok"

    def do_POST(self) -> None:  # noqa: N802 - name fixed by http.server
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])).decode("utf-8"))
        type(self).requests.append((self.path, body))
        mode = type(self).mode
        if mode == "http500":
            return self._send(500, b"model crashed")
        if mode == "not_json":
            return self._send(200, b"<html>")
        if mode == "error_field":
            return self._send(200, json.dumps({"error": "model 'x' not found"}).encode())
        if self.path == "/api/embed":
            n = len(body["input"]) - (1 if mode == "short" else 0)
            vectors = [[float(i), 1.0, 0.5] for i in range(n)]
            return self._send(200, json.dumps({"embeddings": vectors}).encode())
        if self.path == "/api/chat":
            reply = {"message": {"role": "assistant", "content": "BM25는 순위 함수다 [1]"}}
            return self._send(200, json.dumps(reply, ensure_ascii=False).encode("utf-8"))
        return self._send(404, b"no such endpoint")

    def _send(self, status: int, payload: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args: Any) -> None:  # keep test output quiet
        pass


@pytest.fixture
def server() -> Iterator[str]:
    _Fake.requests = []
    _Fake.mode = "ok"
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _Fake)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=5)


def test_embed_sends_all_inputs_and_returns_vectors_in_order(server: str) -> None:
    client = OllamaClient(server + "/", timeout_s=5)
    vectors = client.embed("bge-m3", ["문서 하나", "문서 둘"])
    assert vectors == [[0.0, 1.0, 0.5], [1.0, 1.0, 0.5]]
    assert _Fake.requests == [
        ("/api/embed", {"model": "bge-m3", "input": ["문서 하나", "문서 둘"]})
    ]
    assert client.embed("bge-m3", []) == []
    assert len(_Fake.requests) == 1  # nothing sent for an empty batch


def test_chat_sends_messages_and_options(server: str) -> None:
    client = OllamaClient(server, timeout_s=5)
    reply = client.chat(
        "gemma3:4b", [{"role": "user", "content": "BM25란?"}], options={"temperature": 0.0}
    )
    assert reply == "BM25는 순위 함수다 [1]"
    path, body = _Fake.requests[0]
    assert path == "/api/chat"
    assert body == {
        "model": "gemma3:4b",
        "messages": [{"role": "user", "content": "BM25란?"}],
        "stream": False,
        "options": {"temperature": 0.0},
    }


@pytest.mark.parametrize(
    ("mode", "message"),
    [
        ("http500", "HTTP 500: model crashed"),
        ("not_json", "not JSON"),
        ("error_field", "model 'x' not found"),
        ("short", "unexpected body"),
    ],
)
def test_embed_failures_are_reported_as_data_errors(server: str, mode: str, message: str) -> None:
    _Fake.mode = mode
    with pytest.raises(DataError, match=message):
        OllamaClient(server, timeout_s=5).embed("bge-m3", ["a", "b"])


def test_unreachable_server_and_bad_url() -> None:
    with pytest.raises(DataError, match="cannot reach ollama"):
        OllamaClient("http://127.0.0.1:9", timeout_s=2).embed("bge-m3", ["a"])
    with pytest.raises(ConfigError):
        OllamaClient("file:///etc/passwd")
    with pytest.raises(ConfigError):
        OllamaClient("127.0.0.1:11434")

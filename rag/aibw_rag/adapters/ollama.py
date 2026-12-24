"""Minimal client for a local Ollama server (https://ollama.com), standard library only.

Optional: the lab runs fully without it. It exists so a neural embedding model or a language
model can be swapped in behind the ``Embedder`` / ``Generator`` interfaces.

Endpoints used:
- ``POST /api/embed``  {"model", "input": [text, ...]}            -> {"embeddings": [[...], ...]}
- ``POST /api/chat``   {"model", "messages", "stream": false, "options"} -> {"message": {"content"}}
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import urlsplit

from ..core.errors import ConfigError, DataError

DEFAULT_BASE_URL = "http://127.0.0.1:11434"


class OllamaClient:
    def __init__(self, base_url: str = DEFAULT_BASE_URL, *, timeout_s: float = 120.0) -> None:
        parts = urlsplit(base_url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ConfigError(f"ollama base_url must be an http(s) URL, got {base_url!r}")
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s

    def embed(self, model: str, inputs: Sequence[str]) -> list[list[float]]:
        """One embedding per input text, in order."""
        if not inputs:
            return []
        body = self._post("/api/embed", {"model": model, "input": list(inputs)})
        embeddings = body.get("embeddings")
        if (
            not isinstance(embeddings, list)
            or len(embeddings) != len(inputs)
            or not all(isinstance(e, list) and e for e in embeddings)
        ):
            raise DataError(
                f"ollama /api/embed returned an unexpected body for model {model!r} "
                f"({len(inputs)} inputs)"
            )
        dims = {len(e) for e in embeddings}
        if len(dims) != 1:
            raise DataError("ollama /api/embed returned embeddings of different lengths")
        return [[float(x) for x in e] for e in embeddings]

    def chat(
        self,
        model: str,
        messages: Sequence[Mapping[str, str]],
        *,
        options: Mapping[str, Any] | None = None,
    ) -> str:
        """The assistant's reply text for a non-streaming chat request."""
        payload: dict[str, Any] = {"model": model, "messages": list(messages), "stream": False}
        if options:
            payload["options"] = dict(options)
        body = self._post("/api/chat", payload)
        message = body.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise DataError(f"ollama /api/chat returned no message content for model {model!r}")
        return content

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        request = urllib.request.Request(  # noqa: S310 - scheme checked in __init__
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout_s) as response:  # noqa: S310
                raw = response.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise DataError(f"ollama {path} failed with HTTP {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise DataError(
                f"cannot reach ollama at {self.base_url} ({exc}); is the server running?"
            ) from exc
        try:
            body = json.loads(raw)
        except ValueError as exc:
            raise DataError(f"ollama {path} returned a body that is not JSON") from exc
        if not isinstance(body, dict):
            raise DataError(f"ollama {path} returned a body that is not a JSON object")
        if isinstance(body.get("error"), str):
            raise DataError(f"ollama {path} error: {body['error']}")
        return body

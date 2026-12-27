"""``python -m aibw_rag.workspace``: the service behind "내 글에 물어보기".

Without any setting it finds the AI (Ollama) of the computer it runs on. For those who have it
elsewhere: AIBW_OLLAMA_URL, and AIBW_AI_MODELS (names with commas between them, the best first).
"""

from __future__ import annotations

import argparse
import os

import uvicorn

from ..adapters.ollama import DEFAULT_BASE_URL, OllamaClient
from .answers import MODELS, Writer
from .service import Shelves, create_app


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m aibw_rag.workspace")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8591)
    given = parser.parse_args()
    named = os.environ.get("AIBW_AI_MODELS", "").split(",")
    ai = OllamaClient(os.environ.get("AIBW_OLLAMA_URL") or DEFAULT_BASE_URL, timeout_s=5.0)
    shelves = Shelves()
    writer = Writer(ai, [name.strip() for name in named if name.strip()] or MODELS, shelves.tidy)
    uvicorn.run(
        create_app(writer, shelves),
        host=given.host,
        port=given.port,
        access_log=False,
        log_level="warning",
    )


if __name__ == "__main__":
    main()

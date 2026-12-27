#!/usr/bin/env sh
# Starts the RAG lab. The first run creates .venv and installs what it needs.
# Extra arguments go to "aibw-rag serve", for example --no-open --port 8791.
set -eu
cd "$(dirname "$0")"
# Nothing is created or removed unless this is the lab's own folder.
if [ ! -f pyproject.toml ] || [ ! -f aibw_rag/cli.py ]; then
    echo "실험실 폴더를 열지 못했습니다. 이 파일을 rag 폴더 안에 둔 채로 다시 실행해 주세요."
    exit 1
fi

find_venv_python() {
    PY=.venv/bin/python
    [ -x "$PY" ] || PY=.venv/Scripts/python.exe
}

# .lab-installed is written only after a successful install. A .venv without it is kept only
# when everything the lab needs can be imported; otherwise it is half made and is rebuilt.
find_venv_python
if [ -x "$PY" ] && [ ! -f .venv/.lab-installed ] &&
    "$PY" -c 'import numpy, fastapi, uvicorn, pypdf' >/dev/null 2>&1; then
    : > .venv/.lab-installed
fi

if [ ! -x "$PY" ] || [ ! -f .venv/.lab-installed ]; then
    rm -rf .venv
    BASE=
    for candidate in python3 python; do
        if "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)' \
            >/dev/null 2>&1; then
            BASE=$candidate
            break
        fi
    done
    if [ -z "$BASE" ]; then
        echo "파이썬 3.12 이상이 필요합니다."
        echo "https://www.python.org/downloads/ 에서 내려받아 설치한 뒤 다시 실행해 주세요."
        exit 1
    fi

    echo "처음 실행이라 필요한 것을 설치합니다. 몇 분 걸릴 수 있습니다."
    if "$BASE" -m venv .venv && find_venv_python && "$PY" -m pip install -e ".[api,pdf]"; then
        : > .venv/.lab-installed
    else
        rm -rf .venv
        echo "설치하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 실행해 주세요."
        exit 1
    fi
fi

exec "$PY" -m aibw_rag.cli serve "$@"

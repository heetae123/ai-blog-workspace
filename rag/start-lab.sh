#!/usr/bin/env sh
# Starts the RAG lab. The first run creates .venv and installs what it needs.
set -eu
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ] && [ ! -x .venv/Scripts/python.exe ]; then
    if command -v python3 >/dev/null 2>&1; then
        python3 -m venv .venv
    else
        python -m venv .venv
    fi
fi
PY=.venv/bin/python
[ -x "$PY" ] || PY=.venv/Scripts/python.exe

if [ ! -f .venv/.lab-installed ]; then
    echo "First run: installing, please wait..."
    "$PY" -m pip install -e ".[api,pdf]"
    : > .venv/.lab-installed
fi

exec "$PY" -m aibw_rag.cli serve

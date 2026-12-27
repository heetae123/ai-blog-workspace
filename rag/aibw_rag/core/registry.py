"""Run history in SQLite: every stage execution (succeeded, reused, failed), its settings, inputs,
timing and error, plus evaluation metrics and asked questions.

The registry records what happened; the artifact store holds the outputs. Deleting the registry
loses history but not outputs, and outputs are still found by key.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import traceback as tb
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .hashing import canonical_json

SCHEMA_VERSION = "1"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (name, config_hash)
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id INTEGER REFERENCES experiments(id),
  stage TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'succeeded', 'reused', 'failed', 'interrupted')),
  config_json TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  artifact_dir TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms REAL,
  stats_json TEXT,
  error_type TEXT,
  error_message TEXT,
  traceback TEXT,
  code_version TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_stage_key ON runs (stage, key);
CREATE INDEX IF NOT EXISTS runs_experiment ON runs (experiment_id);
CREATE TABLE IF NOT EXISTS metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  experiment_id INTEGER REFERENCES experiments(id),
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  value REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS metrics_run ON metrics (run_id);
CREATE TABLE IF NOT EXISTS query_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id INTEGER REFERENCES experiments(id),
  query TEXT NOT NULL,
  trace_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
"""

_JSON_COLUMNS = {"config_json": "config", "inputs_json": "inputs", "stats_json": "stats"}


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


class Registry:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock, self._conn:
            self._conn.execute("PRAGMA foreign_keys = ON")
            self._conn.executescript(_SCHEMA)
            self._conn.execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)",
                (SCHEMA_VERSION,),
            )

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # -- experiments -------------------------------------------------------------------------

    def upsert_experiment(self, name: str, config: dict[str, Any], config_hash: str) -> int:
        """One row per (name, settings) pair, so a changed setting is a new version."""
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT OR IGNORE INTO experiments (name, config_hash, config_json, created_at)"
                " VALUES (?, ?, ?, ?)",
                (name, config_hash, canonical_json(config), _now()),
            )
            row = self._conn.execute(
                "SELECT id FROM experiments WHERE name = ? AND config_hash = ?", (name, config_hash)
            ).fetchone()
        return int(row["id"])

    def list_experiments(self) -> list[dict[str, Any]]:
        """Each experiment name with its newest settings version and that version's last run."""
        sql = """
        SELECT e.id, e.name, e.config_hash, e.created_at,
               (SELECT COUNT(*) FROM experiments e2 WHERE e2.name = e.name) AS versions,
               (SELECT r.status FROM runs r WHERE r.experiment_id = e.id
                 ORDER BY r.id DESC LIMIT 1) AS last_status,
               (SELECT r.stage FROM runs r WHERE r.experiment_id = e.id
                 ORDER BY r.id DESC LIMIT 1) AS last_stage,
               (SELECT r.started_at FROM runs r WHERE r.experiment_id = e.id
                 ORDER BY r.id DESC LIMIT 1) AS last_run_at
        FROM experiments e
        WHERE e.id = (SELECT MAX(e3.id) FROM experiments e3 WHERE e3.name = e.name)
        ORDER BY e.name
        """
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql).fetchall()]

    # -- runs --------------------------------------------------------------------------------

    def start_run(
        self,
        *,
        experiment_id: int | None,
        stage: str,
        label: str,
        key: str,
        config: dict[str, Any],
        inputs: dict[str, Any],
        code_version: str,
    ) -> int:
        """Insert a ``running`` row. Older ``running`` rows of the same stage and key belong to
        a process that died, so they become ``interrupted``."""
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE runs SET status = 'interrupted', finished_at = ?"
                " WHERE stage = ? AND key = ? AND status = 'running'",
                (_now(), stage, key),
            )
            cur = self._conn.execute(
                "INSERT INTO runs (experiment_id, stage, label, key, status, config_json,"
                " inputs_json, started_at, code_version)"
                " VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)",
                (
                    experiment_id,
                    stage,
                    label,
                    key,
                    canonical_json(config),
                    canonical_json(inputs),
                    _now(),
                    code_version,
                ),
            )
        return int(cur.lastrowid or 0)

    def finish_run(
        self,
        run_id: int,
        *,
        status: str,
        artifact_dir: str | None,
        duration_ms: float,
        stats: dict[str, Any] | None = None,
    ) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE runs SET status = ?, artifact_dir = ?, finished_at = ?, duration_ms = ?,"
                " stats_json = ? WHERE id = ?",
                (status, artifact_dir, _now(), duration_ms, canonical_json(stats or {}), run_id),
            )

    def fail_run(self, run_id: int, exc: BaseException, *, duration_ms: float) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE runs SET status = 'failed', finished_at = ?, duration_ms = ?,"
                " error_type = ?, error_message = ?, traceback = ? WHERE id = ?",
                (
                    _now(),
                    duration_ms,
                    type(exc).__name__,
                    str(exc),
                    "".join(tb.format_exception(type(exc), exc, exc.__traceback__)),
                    run_id,
                ),
            )

    def record_reused(
        self,
        *,
        experiment_id: int | None,
        stage: str,
        label: str,
        key: str,
        config: dict[str, Any],
        inputs: dict[str, Any],
        artifact_dir: str,
        stats: dict[str, Any],
        code_version: str,
    ) -> int:
        now = _now()
        with self._lock, self._conn:
            cur = self._conn.execute(
                "INSERT INTO runs (experiment_id, stage, label, key, status, config_json,"
                " inputs_json, artifact_dir, started_at, finished_at, duration_ms, stats_json,"
                " code_version) VALUES (?, ?, ?, ?, 'reused', ?, ?, ?, ?, ?, 0, ?, ?)",
                (
                    experiment_id,
                    stage,
                    label,
                    key,
                    canonical_json(config),
                    canonical_json(inputs),
                    artifact_dir,
                    now,
                    now,
                    canonical_json(stats),
                    code_version,
                ),
            )
        return int(cur.lastrowid or 0)

    def get_run(self, run_id: int) -> dict[str, Any] | None:
        sql = (
            "SELECT r.*, e.name AS experiment FROM runs r"
            " LEFT JOIN experiments e ON e.id = r.experiment_id WHERE r.id = ?"
        )
        with self._lock:
            row = self._conn.execute(sql, (run_id,)).fetchone()
        return _decode(row) if row else None

    def list_runs(
        self,
        *,
        experiment: str | None = None,
        stage: str | None = None,
        status: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Newest first. Tracebacks are left out; ``get_run`` returns them."""
        where, args = [], []
        if experiment is not None:
            where.append("e.name = ?")
            args.append(experiment)
        if stage is not None:
            where.append("r.stage = ?")
            args.append(stage)
        if status is not None:
            where.append("r.status = ?")
            args.append(status)
        sql = (
            "SELECT r.id, r.experiment_id, e.name AS experiment, r.stage, r.label, r.key, r.status,"
            " r.artifact_dir, r.started_at, r.finished_at, r.duration_ms, r.stats_json,"
            " r.error_type, r.error_message, r.code_version"
            " FROM runs r LEFT JOIN experiments e ON e.id = r.experiment_id"
            + (" WHERE " + " AND ".join(where) if where else "")
            + " ORDER BY r.id DESC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, (*args, max(1, min(int(limit), 1000)))).fetchall()
        return [_decode(r) for r in rows]

    # -- metrics -----------------------------------------------------------------------------

    def record_metrics(
        self, run_id: int, experiment_id: int | None, rows: list[tuple[str, str, float]]
    ) -> None:
        """``rows`` are (scope, name, value), for example ("retrieve", "recall@5", 0.8)."""
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM metrics WHERE run_id = ?", (run_id,))
            self._conn.executemany(
                "INSERT INTO metrics (run_id, experiment_id, scope, name, value)"
                " VALUES (?, ?, ?, ?, ?)",
                [(run_id, experiment_id, scope, name, float(value)) for scope, name, value in rows],
            )

    def latest_metrics(self, experiment: str) -> dict[str, Any] | None:
        """Metrics of the newest evaluation of ``experiment`` (any settings version)."""
        sql = (
            "SELECT r.id, r.key, r.finished_at, e.config_hash FROM runs r"
            " JOIN experiments e ON e.id = r.experiment_id"
            " WHERE e.name = ? AND r.stage = 'evaluate' AND r.status IN ('succeeded', 'reused')"
            " ORDER BY r.id DESC LIMIT 1"
        )
        with self._lock:
            run = self._conn.execute(sql, (experiment,)).fetchone()
            if run is None:
                return None
            rows = self._conn.execute(
                "SELECT scope, name, value FROM metrics WHERE run_id = ? ORDER BY id", (run["id"],)
            ).fetchall()
        metrics: dict[str, dict[str, float]] = {}
        for r in rows:
            metrics.setdefault(r["scope"], {})[r["name"]] = r["value"]
        return {
            "experiment": experiment,
            "run_id": run["id"],
            "key": run["key"],
            "config_hash": run["config_hash"],
            "finished_at": run["finished_at"],
            "metrics": metrics,
        }

    # -- questions ---------------------------------------------------------------------------

    def log_query(self, experiment_id: int | None, query: str, trace: dict[str, Any]) -> int:
        with self._lock, self._conn:
            cur = self._conn.execute(
                "INSERT INTO query_log (experiment_id, query, trace_json, created_at)"
                " VALUES (?, ?, ?, ?)",
                (experiment_id, query, canonical_json(trace), _now()),
            )
        return int(cur.lastrowid or 0)

    def list_queries(self, *, limit: int = 20) -> list[dict[str, Any]]:
        sql = (
            "SELECT q.id, e.name AS experiment, q.query, q.trace_json, q.created_at"
            " FROM query_log q LEFT JOIN experiments e ON e.id = q.experiment_id"
            " ORDER BY q.id DESC LIMIT ?"
        )
        with self._lock:
            rows = self._conn.execute(sql, (max(1, min(int(limit), 1000)),)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["trace"] = json.loads(d.pop("trace_json"))
            out.append(d)
        return out


def _decode(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    for column, name in _JSON_COLUMNS.items():
        if column in d:
            raw = d.pop(column)
            d[name] = json.loads(raw) if raw else {}
    return d

"""DB log handler (MODULE_CONTRACTS 20.3): ``apps.adminops.logsink.DbLogHandler``.

Records go to a bounded in-process queue and a dedicated thread writes them in batches on its
own autocommit DB connection, so a rolled-back request transaction or a broken transaction state
never loses or blocks a log line. A full queue or a DB error drops the record and counts it
(``dropped``); ``emit`` never raises. ``AIBW_LOG_DB_MODE``: ``thread`` (default), ``sync``
(write immediately, for tests), ``off``.
"""

from __future__ import annotations

import atexit
import json
import logging
import queue
import threading
import weakref
from typing import Any

from django.conf import settings
from django.db import connections

QUEUE_SIZE = 1000
FLUSH_SECONDS = 1.0
SHUTDOWN_SECONDS = 5.0
MODES = ("thread", "sync", "off")

_COLUMNS = (
    "kind",
    "timestamp",
    "level",
    "level_no",
    "module",
    "process",
    "action",
    "message",
    "trace_id",
    "job_id",
    "post_id",
    "actor_id",
    "error_code",
    "duration_ms",
    "retry_count",
    "status",
    "details",
)
_INSERT = (
    "INSERT INTO adminops_eventlog ("
    + ", ".join(_COLUMNS)
    + ") VALUES ("
    + ", ".join("%s::jsonb" if c == "details" else "%s" for c in _COLUMNS)
    + ")"
)

_handlers: weakref.WeakSet[DbLogHandler] = weakref.WeakSet()


def _close_all() -> None:
    for handler in list(_handlers):
        try:
            handler.close()
        except Exception:  # noqa: BLE001 - never fail interpreter shutdown
            pass


atexit.register(_close_all)
_guard = threading.local()


def _param(row: dict[str, Any], column: str) -> Any:
    value = row[column]
    if column == "details" and value is not None:
        return json.dumps(value, ensure_ascii=False, default=str)
    return str(value) if column == "kind" else value


def configured_mode() -> str:
    mode = str(getattr(settings, "AIBW_LOG_DB_MODE", "thread")).lower()
    return mode if mode in MODES else "thread"


def sink_state() -> dict[str, Any]:
    """Health ``log_sink``: configured mode and records dropped by this process's handlers."""
    return {"mode": configured_mode(), "dropped": sum(h.dropped for h in list(_handlers))}


class DbLogHandler(logging.Handler):
    def __init__(self, level: int | str = logging.INFO, mode: str | None = None) -> None:
        super().__init__(level)
        self._mode = mode
        self.dropped = 0
        self._queue: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=QUEUE_SIZE)
        self._thread: threading.Thread | None = None
        self._thread_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._conn: Any = None
        self._conn_lock = threading.Lock()
        _handlers.add(self)

    @property
    def mode(self) -> str:
        return self._mode or configured_mode()

    # --- logging.Handler ---
    def emit(self, record: logging.LogRecord) -> None:
        if getattr(_guard, "busy", False):
            return  # a log line produced while writing logs
        try:
            mode = self.mode
            if mode == "off":
                return
            # Imported here: LOGGING builds this handler before the app registry (and the
            # EventLog model that ``records`` imports) is ready.
            from apps.adminops import records

            if not records.should_store(record):
                return
            row = records.row_from_record(record)
        except Exception:
            self.dropped += 1
            return
        if mode == "sync":
            self._write([row])
            return
        try:
            self._queue.put_nowait(row)
        except queue.Full:
            self.dropped += 1
            return
        self._ensure_thread()

    def flush(self) -> None:
        """Write what is queued (up to 5 s)."""
        deadline = threading.Event()
        timer = threading.Timer(SHUTDOWN_SECONDS, deadline.set)
        timer.daemon = True
        timer.start()
        try:
            while not deadline.is_set():
                batch = self._drain()
                if not batch:
                    return
                self._write(batch)
        finally:
            timer.cancel()

    def close(self) -> None:
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=SHUTDOWN_SECONDS)
        try:
            self.flush()
        finally:
            self.close_connection()
            super().close()

    # --- internals ---
    def _ensure_thread(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        with self._thread_lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(target=self._run, name="aibw-db-log", daemon=True)
            self._thread.start()

    def _drain(self, limit: int = 200) -> list[dict[str, Any]]:
        batch: list[dict[str, Any]] = []
        while len(batch) < limit:
            try:
                batch.append(self._queue.get_nowait())
            except queue.Empty:
                break
        return batch

    def _run(self) -> None:
        while not self._stop_event.wait(FLUSH_SECONDS):
            batch = self._drain()
            if batch:
                self._write(batch)

    def _connection(self) -> Any:
        if self._conn is None:
            self._conn = connections.create_connection("default")
            self._conn.set_autocommit(True)
        return self._conn

    def close_connection(self) -> None:
        with self._conn_lock:
            if self._conn is not None:
                try:
                    self._conn.close()
                finally:
                    self._conn = None

    def _write(self, batch: list[dict[str, Any]]) -> None:
        _guard.busy = True
        try:
            with self._conn_lock:
                conn = self._connection()
                params = [tuple(_param(row, c) for c in _COLUMNS) for row in batch]
                with conn.cursor() as cursor:
                    cursor.executemany(_INSERT, params)
        except Exception:
            self.dropped += len(batch)
            self.close_connection()
        finally:
            _guard.busy = False

"""``manage.py check_runtime``: is this environment running (MODULE_CONTRACTS 21.7)?

Used by ``deploy.sh`` after ``up``: the database answers and every expected process
(``AIBW_EXPECTED_PROCESSES``: worker, sync_scheduler, asset_scheduler) has a heartbeat younger than
45 seconds. Prints one JSON object. Exit 0 healthy, 1 not healthy (after ``--wait`` seconds of
retrying, because processes need a moment to start).
"""

from __future__ import annotations

import json
import time
from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from apps.adminops import health

POLL_SECONDS = 3


def evaluate() -> dict[str, Any]:
    db, latency = health.probe_db()
    rows = health.process_rows() if db == "OK" else []
    fresh = {r["name"] for r in rows if r["state"] == "OK"}
    expected = health.expected_processes()
    missing = [p for p in expected if p not in fresh]
    ok = db == "OK" and not missing
    return {
        "ok": ok,
        "db": db,
        "db_latency_ms": latency,
        "expected": expected,
        "missing_or_stale": missing,
        "processes": [
            {"name": r["name"], "state": r["state"], "age_seconds": r["age_seconds"]} for r in rows
        ],
    }


class Command(BaseCommand):
    help = "Exit 0 when the database and all expected worker/scheduler heartbeats are fresh."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--wait", type=int, default=0, help="retry up to N seconds")

    def handle(self, *args: Any, **options: Any) -> None:
        deadline = time.monotonic() + max(0, int(options["wait"]))
        report = evaluate()
        while not report["ok"] and time.monotonic() < deadline:
            time.sleep(POLL_SECONDS)
            report = evaluate()
        self.stdout.write(json.dumps(report))
        if not report["ok"]:
            raise SystemExit(1)

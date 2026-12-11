"""``python manage.py run_worker``: the durable job worker (MODULE_CONTRACTS 10.4)."""

from __future__ import annotations

import signal
import threading
from types import FrameType
from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from apps.jobs.worker import Worker, WorkerConfig


class Command(BaseCommand):
    help = "Run the A09 job worker. SIGTERM/SIGINT stop it gracefully."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument(
            "--once", action="store_true", help="Run what is runnable now, then exit."
        )
        parser.add_argument(
            "--max-jobs", type=int, default=None, help="Exit after N executed jobs."
        )
        parser.add_argument("--poll-interval", type=float, default=1.0)
        parser.add_argument("--lease-seconds", type=int, default=60)
        parser.add_argument("--heartbeat-seconds", type=float, default=15.0)
        parser.add_argument("--shutdown-grace", type=float, default=30.0)

    def handle(self, *args: Any, **options: Any) -> None:
        worker = Worker(
            WorkerConfig(
                poll_interval=options["poll_interval"],
                lease_seconds=options["lease_seconds"],
                heartbeat_seconds=options["heartbeat_seconds"],
                shutdown_grace=options["shutdown_grace"],
            )
        )

        def _stop(signum: int, frame: FrameType | None) -> None:
            worker.request_stop()

        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGTERM, _stop)
            signal.signal(signal.SIGINT, _stop)

        processed = worker.run(once=options["once"], max_jobs=options["max_jobs"])
        self.stdout.write(f"run_worker finished: {processed} job(s) executed")

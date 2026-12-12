"""``python manage.py run_sync_scheduler``: enqueues due Drive syncs (MODULE_CONTRACTS 13.5)."""

from __future__ import annotations

import signal
import threading
from types import FrameType
from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from apps.jobs import interfaces as jobs
from apps.posts import sync


class Command(BaseCommand):
    help = "Run the A03 Drive sync scheduler (every AIBW_SYNC_TICK_SECONDS). SIGTERM stops it."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--once", action="store_true", help="One pass, then exit.")

    def handle(self, *args: Any, **options: Any) -> None:
        stop = threading.Event()

        def _stop(signum: int, frame: FrameType | None) -> None:
            stop.set()

        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGTERM, _stop)
            signal.signal(signal.SIGINT, _stop)
        beater = jobs.start_beating("sync_scheduler")  # A09 19.7: alive every 15 s
        try:
            total = sync.run_scheduler(once=bool(options["once"]), stop=stop)
        finally:
            beater.stop()
        self.stdout.write(f"run_sync_scheduler finished: {total} job(s) enqueued")

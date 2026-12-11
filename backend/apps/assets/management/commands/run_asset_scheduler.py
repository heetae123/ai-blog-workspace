"""``python manage.py run_asset_scheduler``: files ASSET_UPLOAD jobs (MODULE_CONTRACTS 15.3)."""

from __future__ import annotations

import signal
import threading
from types import FrameType
from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from apps.assets import scheduler


class Command(BaseCommand):
    help = "Run the A06 upload scheduler (every AIBW_ASSET_TICK_SECONDS, 30 s). SIGTERM stops it."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--once", action="store_true", help="One pass, then exit.")

    def handle(self, *args: Any, **options: Any) -> None:
        stop = threading.Event()

        def _stop(signum: int, frame: FrameType | None) -> None:
            stop.set()

        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGTERM, _stop)
            signal.signal(signal.SIGINT, _stop)
        total = scheduler.run_scheduler(once=bool(options["once"]), stop=stop)
        self.stdout.write(f"run_asset_scheduler finished: {total} job(s) enqueued")

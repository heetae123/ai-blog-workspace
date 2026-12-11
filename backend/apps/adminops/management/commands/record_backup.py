"""``manage.py record_backup``: store a backup manifest (MODULE_CONTRACTS 20.4).

``backup.sh`` pipes ``manifest.json`` to the standard input (the backup directory is never
mounted into the container). Exit codes: 0 recorded (or unchanged), 2 invalid manifest or wrong
environment. ``--restore-test`` records a ``restore-test.json`` for ``--backup-id`` instead.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.adminops import backups

MAX_INPUT = backups.MANIFEST_MAX_BYTES + 1


class Command(BaseCommand):
    help = "Record a backup manifest (stdin or --file) in the A11 backup table."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--file", default="-", help="manifest.json path, or - for stdin")
        parser.add_argument(
            "--restore-test",
            action="store_true",
            help="the input is restore-test.json of --backup-id",
        )
        parser.add_argument("--backup-id", default=None)

    def handle(self, *args: Any, **options: Any) -> None:
        text = self._read(options["file"])
        try:
            if options["restore_test"]:
                if not options["backup_id"]:
                    raise backups.ManifestError("--backup-id is required with --restore-test")
                body = json.loads(text)
                if not isinstance(body, dict):
                    raise backups.ManifestError("restore-test.json must be an object")
                changed = backups.record_restore_test(options["backup_id"], body)
            else:
                changed = backups.record_manifest(backups.parse_manifest_text(text))
        except (backups.ManifestError, ValueError) as exc:
            self.stderr.write(f"record_backup: invalid input: {exc}")
            raise SystemExit(2) from exc
        self.stdout.write("recorded" if changed else "unchanged")

    def _read(self, path: str) -> str:
        try:
            if path == "-":
                return sys.stdin.read(MAX_INPUT)
            with open(path, encoding="utf-8") as handle:
                return handle.read(MAX_INPUT)
        except OSError as exc:
            raise CommandError(f"cannot read {path}: {exc.strerror}") from exc

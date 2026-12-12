"""TEST-only: inject a failure into the fake GitHub adapter (MODULE_CONTRACTS 19.7, 21.8).

manage.py fake_github_fault --user owner@example.com --op update_branch --error CONFLICT --times 2
manage.py fake_github_fault --user <uuid> --clear
"""

from __future__ import annotations

import uuid
from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.publish.adapters import fake_github


class Command(BaseCommand):
    help = "Inject a fault into the fake GitHub adapter (APP_ENV=TEST with fake externals only)."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--user", required=True, help="User id (UUID) or e-mail address")
        parser.add_argument("--op", default="*", help="Adapter operation or * for any")
        parser.add_argument("--error", choices=fake_github.FAULT_ERRORS)
        parser.add_argument("--times", type=int, default=1)
        parser.add_argument("--retry-after", type=int, help="Seconds reported by RATE_LIMIT")
        parser.add_argument("--clear", action="store_true", help="Remove all injected faults")

    def handle(self, *args: Any, **options: Any) -> None:
        if settings.APP_ENV != "TEST" or settings.AIBW_EXTERNAL_MODE != "fake":
            raise CommandError("fake_github_fault only runs with APP_ENV=TEST and fake externals.")
        owner_id = self._owner(options["user"])
        if options["clear"]:
            fake_github.clear_faults(owner_id)
            self.stdout.write("cleared")
            return
        if not options["error"]:
            raise CommandError("--error is required unless --clear is given.")
        if options["retry_after"] is not None:
            fake_github.set_option(owner_id, "retry_after", options["retry_after"])
        try:
            fake_github.inject_fault(owner_id, options["op"], options["error"], options["times"])
        except ValueError as exc:
            raise CommandError(str(exc)) from exc
        self.stdout.write(f"injected {options['error']} x{options['times']} into {options['op']}")

    @staticmethod
    def _owner(raw: str) -> uuid.UUID:
        model = get_user_model()
        try:
            return uuid.UUID(raw)
        except ValueError:
            user = model.objects.filter(email__iexact=raw).first()
            if user is None:
                raise CommandError(f"No user {raw!r}.") from None
            return uuid.UUID(str(user.pk))

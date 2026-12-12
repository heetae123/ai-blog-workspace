"""TEST-only: create a repository (and its branch) in the fake GitHub (MODULE_CONTRACTS 19.7, 21.8).

manage.py fake_github_seed --user owner@example.com --owner tester --repo blog [--branch main]
"""

from __future__ import annotations

import uuid
from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.publish.adapters import fake_github


class Command(BaseCommand):
    help = "Seed a fake GitHub repository (APP_ENV=TEST with fake externals only)."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--user", required=True, help="User id (UUID) or e-mail address")
        parser.add_argument("--owner", required=True, help="Repository owner (GitHub login)")
        parser.add_argument("--repo", required=True, help="Repository name")
        parser.add_argument("--branch", default="main", help="Default branch (default: main)")
        parser.add_argument("--private", action="store_true", help="Make the repository private")
        parser.add_argument("--read-only", action="store_true", help="The user cannot push")

    def handle(self, *args: Any, **options: Any) -> None:
        if settings.APP_ENV != "TEST" or settings.AIBW_EXTERNAL_MODE != "fake":
            raise CommandError("fake_github_seed only runs with APP_ENV=TEST and fake externals.")
        owner_id = self._owner(options["user"])
        fake_github.seed_repository(
            owner_id,
            options["owner"],
            options["repo"],
            private=bool(options["private"]),
            default_branch=options["branch"],
            can_push=not options["read_only"],
        )
        self.stdout.write(f"seeded {options['owner']}/{options['repo']}@{options['branch']}")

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

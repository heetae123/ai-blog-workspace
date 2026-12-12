"""Reset a forgotten password locally; all sessions of that user are invalidated."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.accounts import authn
from apps.accounts.management.commands._password_input import check_policy, read_password
from apps.accounts.managers import normalize_email
from apps.accounts.models import User


class Command(BaseCommand):
    help = "Set a new password for a user. The password is read from the prompt or stdin only."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--email", required=True)

    def handle(self, *args: Any, **options: Any) -> None:
        email = normalize_email(options["email"])
        user = User.objects.filter(email=email).first()
        if user is None:
            raise CommandError("No such user.")
        password = read_password()
        check_policy(password, user)
        user.set_password(password)
        user.save(update_fields=["password"])
        removed = authn.invalidate_sessions(user)
        authn.clear_failures(email)  # a reset also lifts a login lock
        self.stdout.write(f"Password reset for {email}; {removed} session(s) invalidated.")

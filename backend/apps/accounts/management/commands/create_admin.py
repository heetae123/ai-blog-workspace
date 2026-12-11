"""Create the first administrator (no public sign-up exists, AUD-06)."""

from __future__ import annotations

from typing import Any

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.core.validators import validate_email

from apps.accounts.management.commands._password_input import check_policy, read_password
from apps.accounts.managers import normalize_email
from apps.accounts.models import User


class Command(BaseCommand):
    help = "Create an ADMIN user. The password is read from the prompt or stdin only."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--email", required=True)
        parser.add_argument(
            "--allow-additional",
            action="store_true",
            help="Allow creating an admin although users already exist.",
        )

    def handle(self, *args: Any, **options: Any) -> None:
        email = normalize_email(options["email"])
        try:
            validate_email(email)
        except ValidationError as exc:
            raise CommandError("Invalid email address.") from exc
        if User.objects.exists() and not options["allow_additional"]:
            raise CommandError(
                "A user already exists. Pass --allow-additional to create another admin."
            )
        if User.objects.filter(email=email).exists():
            raise CommandError("That email is already registered.")
        password = read_password()
        check_policy(password, User(email=email))
        User.objects.create_superuser(email=email, password=password)
        self.stdout.write(f"Admin created: {email}")

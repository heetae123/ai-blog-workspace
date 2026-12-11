"""Password input for management commands: prompt on a terminal, one line from stdin otherwise.

Never taken from arguments or environment variables (MODULE_CONTRACTS 12.1).
"""

from __future__ import annotations

import getpass
import sys

from django.contrib.auth import password_validation
from django.core.exceptions import ValidationError
from django.core.management.base import CommandError

from apps.accounts.models import User

MIN_LEN, MAX_LEN = 12, 128


def read_password() -> str:
    if sys.stdin.isatty():
        first = getpass.getpass("Password: ")
        if getpass.getpass("Password (again): ") != first:
            raise CommandError("Passwords do not match.")
        return first
    line = sys.stdin.readline()
    if not line:
        raise CommandError("No password received on stdin.")
    return line.rstrip("\r\n")


def check_policy(password: str, user: User | None = None) -> None:
    if not MIN_LEN <= len(password) <= MAX_LEN:
        raise CommandError(f"Password must be {MIN_LEN}-{MAX_LEN} characters.")
    try:
        password_validation.validate_password(password, user)
    except ValidationError as exc:
        raise CommandError("; ".join(exc.messages)) from exc

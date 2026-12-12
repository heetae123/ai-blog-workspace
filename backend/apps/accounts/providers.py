"""Provider keys, scopes and URLs shared by views, services and adapters (MODULE_CONTRACTS 12.2)."""

from __future__ import annotations

import re
from typing import Literal

from django.conf import settings

ProviderKey = Literal["GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB"]

PATH_TO_KEY: dict[str, ProviderKey] = {
    "google_login": "GOOGLE_LOGIN",
    "google_drive": "GOOGLE_DRIVE",
    "github": "GITHUB",
}
KEY_TO_PATH: dict[str, str] = {v: k for k, v in PATH_TO_KEY.items()}
PROVIDER_ORDER: tuple[ProviderKey, ...] = ("GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB")

SCOPES: dict[str, tuple[str, ...]] = {
    "GOOGLE_LOGIN": ("openid", "email"),
    "GOOGLE_DRIVE": ("https://www.googleapis.com/auth/drive.file",),
    "GITHUB": ("repo",),
}

DEFAULT_CONNECTIONS_PATH = "/settings/connections"
DEFAULT_LOGIN_RETURN = "/"
RETURN_TO_PATTERN = r"^/(?!/)[A-Za-z0-9\-._~/%?=&]*$"


def redirect_uri(provider_path: str) -> str:
    return f"{settings.AIBW_PUBLIC_ORIGIN}/api/v1/auth/oauth/{provider_path}/callback"


# Google answers the short OIDC scope names with their full URLs in the token response
# (`email` -> `https://www.googleapis.com/auth/userinfo.email`), so both spellings count.
SCOPE_ALIASES: dict[str, frozenset[str]] = {
    "email": frozenset({"email", "https://www.googleapis.com/auth/userinfo.email"}),
    "profile": frozenset({"profile", "https://www.googleapis.com/auth/userinfo.profile"}),
}


def scopes_satisfied(granted: tuple[str, ...] | list[str], provider: str) -> bool:
    have = set(granted)
    return all(
        have & SCOPE_ALIASES.get(scope, frozenset({scope}))
        for scope in SCOPES[provider]
        if scope != "openid"
    )


def valid_return_to(value: str) -> bool:
    """Same-origin UI path only: starts with a single `/`, safe characters, <= 512 chars."""
    return len(value) <= 512 and re.fullmatch(RETURN_TO_PATTERN, value) is not None

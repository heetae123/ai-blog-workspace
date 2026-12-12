"""Pure helpers for parsing environment configuration (no Django imports)."""

from __future__ import annotations

from collections.abc import Mapping

from django.core.exceptions import ImproperlyConfigured

APP_ENVS = ("TEST", "STAGING", "PROD")


def parse_app_env(value: str | None) -> str:
    """Return a valid APP_ENV; default TEST, anything else is a configuration error."""
    env = "TEST" if value is None or value == "" else value
    if env not in APP_ENVS:
        raise ImproperlyConfigured(f"APP_ENV must be one of {', '.join(APP_ENVS)}.")
    return env


def parse_csv(value: str | None, default: list[str]) -> list[str]:
    if value is None:
        return default
    return [item.strip() for item in value.split(",") if item.strip()]


def require(environ: Mapping[str, str], name: str) -> str:
    value = environ.get(name)
    if not value:
        raise ImproperlyConfigured(f"Environment variable {name} is required.")
    return value


PLACEHOLDER_SECRET_KEYS = ("change-me",)
MIN_SECRET_KEY_LENGTH = 40


def require_app_env(value: str | None) -> str:
    """APP_ENV is mandatory (a missing value must not silently become TEST)."""
    if not value:
        raise ImproperlyConfigured("APP_ENV is required (TEST, STAGING or PROD).")
    return parse_app_env(value)


def validate_debug(app_env: str, raw: str | None) -> bool:
    debug = raw == "1"
    if debug and app_env != "TEST":
        raise ImproperlyConfigured("DJANGO_DEBUG=1 is only allowed when APP_ENV=TEST.")
    return debug


def validate_secret_key(app_env: str, key: str) -> str:
    if key in PLACEHOLDER_SECRET_KEYS:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY must not be a placeholder value.")
    if app_env != "TEST" and len(key) < MIN_SECRET_KEY_LENGTH:
        raise ImproperlyConfigured(
            f"DJANGO_SECRET_KEY must be at least {MIN_SECRET_KEY_LENGTH} characters outside TEST."
        )
    return key


EXTERNAL_MODES = ("fake", "real")


def validate_external_mode(app_env: str, raw: str | None) -> str:
    """fake external adapters are TEST-only (MODULE_CONTRACTS section 7)."""
    mode = raw or ("fake" if app_env == "TEST" else "real")
    if mode not in EXTERNAL_MODES:
        raise ImproperlyConfigured("AIBW_EXTERNAL_MODE must be fake or real.")
    if mode == "fake" and app_env != "TEST":
        raise ImproperlyConfigured("AIBW_EXTERNAL_MODE=fake is only allowed when APP_ENV=TEST.")
    return mode


def load_token_keys(environ: Mapping[str, str]) -> list[str]:
    """Fernet keys for OAuth token encryption; the first key is current (MODULE_CONTRACTS 12.4).

    Read from AIBW_TOKEN_ENC_KEYS (comma separated) or AIBW_TOKEN_ENC_KEYS_FILE (one per line).
    Format is validated by apps.accounts when it builds the MultiFernet.
    """
    path = environ.get("AIBW_TOKEN_ENC_KEYS_FILE")
    if path:
        with open(path, encoding="utf-8") as fh:
            keys = [line.strip() for line in fh if line.strip()]
    else:
        if environ.get("AIBW_TOKEN_ENC_KEYS") and environ.get("APP_ENV", "TEST") != "TEST":
            raise ImproperlyConfigured("AIBW_TOKEN_ENC_KEYS must be given as a file outside TEST.")
        keys = parse_csv(environ.get("AIBW_TOKEN_ENC_KEYS"), [])
    if not keys:
        raise ImproperlyConfigured(
            "AIBW_TOKEN_ENC_KEYS or AIBW_TOKEN_ENC_KEYS_FILE is required (Fernet keys)."
        )
    return keys


def read_secret(app_env: str, environ: Mapping[str, str], name: str, *, required: bool) -> str:
    """Secret from NAME_FILE (Compose secret) or, in TEST only, from NAME (MODULE_CONTRACTS 21.2).

    STAGING and PROD refuse secrets given as plain environment values so they never appear in
    `docker inspect` or process listings.
    """
    path = environ.get(f"{name}_FILE")
    if path:
        with open(path, encoding="utf-8-sig") as fh:  # tolerate a BOM from Windows editors
            value = fh.read().strip()
        if not value:
            raise ImproperlyConfigured(f"{name}_FILE points to an empty file.")
        return value
    value = environ.get(name, "")
    if value and app_env != "TEST":
        raise ImproperlyConfigured(f"{name} must be given as {name}_FILE outside TEST.")
    if required and not value:
        raise ImproperlyConfigured(f"{name} or {name}_FILE is required.")
    return value

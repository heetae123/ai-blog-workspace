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

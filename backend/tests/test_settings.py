from pathlib import Path

import pytest
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from config.env import load_token_keys, parse_app_env, parse_csv, read_secret, require


def test_cookie_names() -> None:
    assert settings.SESSION_COOKIE_NAME == "aibw_test_sessionid"
    assert settings.CSRF_COOKIE_NAME == "aibw_test_csrftoken"
    assert settings.SESSION_COOKIE_HTTPONLY is True
    assert settings.CSRF_COOKIE_HTTPONLY is False
    assert settings.CSRF_HEADER_NAME == "HTTP_X_CSRFTOKEN"


def test_postgres_only() -> None:
    assert settings.DATABASES["default"]["ENGINE"] == "django.db.backends.postgresql"


@pytest.mark.parametrize("value", ["TEST", "STAGING", "PROD"])
def test_valid_app_env(value: str) -> None:
    assert parse_app_env(value) == value


def test_app_env_default() -> None:
    assert parse_app_env(None) == "TEST"


@pytest.mark.parametrize("value", ["prod", "DEV", "test "])
def test_invalid_app_env(value: str) -> None:
    with pytest.raises(ImproperlyConfigured):
        parse_app_env(value)


def test_require_and_csv() -> None:
    with pytest.raises(ImproperlyConfigured):
        require({}, "DJANGO_SECRET_KEY")
    assert require({"K": "v"}, "K") == "v"
    assert parse_csv(None, ["a"]) == ["a"]
    assert parse_csv("a, b,,", []) == ["a", "b"]


from config.env import require_app_env, validate_debug, validate_secret_key  # noqa: E402

LONG_KEY = "k" * 40


def test_app_env_required() -> None:
    for value in (None, ""):
        with pytest.raises(ImproperlyConfigured):
            require_app_env(value)
    assert require_app_env("PROD") == "PROD"


def test_debug_only_in_test() -> None:
    assert validate_debug("TEST", "1") is True
    assert validate_debug("PROD", None) is False
    for env in ("STAGING", "PROD"):
        with pytest.raises(ImproperlyConfigured):
            validate_debug(env, "1")


def test_secret_key_rules() -> None:
    assert validate_secret_key("TEST", "short") == "short"
    assert validate_secret_key("PROD", LONG_KEY) == LONG_KEY
    for env in ("TEST", "STAGING", "PROD"):
        with pytest.raises(ImproperlyConfigured):
            validate_secret_key(env, "change-me")
    for env in ("STAGING", "PROD"):
        with pytest.raises(ImproperlyConfigured):
            validate_secret_key(env, "k" * 39)


def test_read_secret_prefers_file(tmp_path: Path) -> None:
    f = tmp_path / "secret"
    f.write_text("from-file\n", encoding="utf-8")
    env = {"X_FILE": str(f), "X": "ignored"}
    assert read_secret("PROD", env, "X", required=True) == "from-file"


def test_read_secret_plain_env_only_in_test() -> None:
    assert read_secret("TEST", {"X": "v"}, "X", required=True) == "v"
    for app_env in ("STAGING", "PROD"):
        with pytest.raises(ImproperlyConfigured):
            read_secret(app_env, {"X": "v"}, "X", required=True)


def test_read_secret_required_and_empty_file(tmp_path: Path) -> None:
    with pytest.raises(ImproperlyConfigured):
        read_secret("TEST", {}, "X", required=True)
    assert read_secret("PROD", {}, "X", required=False) == ""
    empty = tmp_path / "empty"
    empty.write_text("  \n", encoding="utf-8")
    with pytest.raises(ImproperlyConfigured):
        read_secret("PROD", {"X_FILE": str(empty)}, "X", required=False)


def test_token_keys_env_value_refused_outside_test(tmp_path: Path) -> None:
    with pytest.raises(ImproperlyConfigured):
        load_token_keys({"APP_ENV": "PROD", "AIBW_TOKEN_ENC_KEYS": "k"})
    f = tmp_path / "keys"
    f.write_text("k1\nk2\n", encoding="utf-8")
    assert load_token_keys({"APP_ENV": "PROD", "AIBW_TOKEN_ENC_KEYS_FILE": str(f)}) == ["k1", "k2"]


def test_read_secret_tolerates_a_windows_bom_and_trailing_newline(tmp_path: Path) -> None:
    """A secret saved with Notepad (UTF-8 with BOM, CRLF) is read as the bare value."""
    from config.env import read_secret

    secret = tmp_path / "google_client_secret"
    secret.write_bytes("\ufeffvalue-123\r\n".encode())
    environ = {"AIBW_GOOGLE_CLIENT_SECRET_FILE": str(secret)}
    value = read_secret("STAGING", environ, "AIBW_GOOGLE_CLIENT_SECRET", required=True)
    assert value == "value-123"

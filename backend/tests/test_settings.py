import pytest
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from config.env import parse_app_env, parse_csv, require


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

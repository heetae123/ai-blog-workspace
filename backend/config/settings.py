"""Django settings. Everything comes from environment variables."""

import os
from pathlib import Path

from config.env import (
    load_token_keys,
    parse_csv,
    read_secret,
    require_app_env,
    validate_debug,
    validate_external_mode,
    validate_secret_key,
)

BASE_DIR = Path(__file__).resolve().parent.parent

APP_ENV = require_app_env(os.environ.get("APP_ENV"))
APP_VERSION = os.environ.get("APP_VERSION", "0.1.0-dev")

SECRET_KEY = validate_secret_key(
    APP_ENV, read_secret(APP_ENV, os.environ, "DJANGO_SECRET_KEY", required=True)
)
DEBUG = validate_debug(APP_ENV, os.environ.get("DJANGO_DEBUG"))
ALLOWED_HOSTS = parse_csv(os.environ.get("DJANGO_ALLOWED_HOSTS"), ["127.0.0.1", "localhost"])
CSRF_TRUSTED_ORIGINS = parse_csv(os.environ.get("DJANGO_CSRF_TRUSTED_ORIGINS"), [])

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "apps.accounts",  # A10
    "apps.posts",  # A03
    "apps.converter",  # A04
    "apps.drive",  # A05
    "apps.assets",  # A06
    "apps.publish",  # A07
    "apps.graph",  # A08
    "apps.jobs",  # A09
    "apps.adminops",  # A11
    "apps.ask",  # A13
]

MIDDLEWARE = [
    "shared.trace.TraceIdMiddleware",
    "shared.trace.RequestLogMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "HOST": os.environ.get("POSTGRES_HOST", ""),
        "PORT": os.environ.get("POSTGRES_PORT", ""),
        "NAME": os.environ.get("POSTGRES_DB", ""),
        "USER": os.environ.get("POSTGRES_USER", ""),
        "PASSWORD": read_secret(APP_ENV, os.environ, "POSTGRES_PASSWORD", required=False),
        # Fail fast so /health reports DEGRADED instead of hanging when the DB is unreachable.
        "OPTIONS": {"connect_timeout": 3},
    }
}

AUTH_USER_MODEL = "accounts.User"
# Largest non-file request body Django reads into memory. Above the converter's 4 MiB request limit
# (MODULE_CONTRACTS 9.5) so the endpoint returns its own 413 code; files (A06) stream separately.
DATA_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "ko-kr"
TIME_ZONE = "Asia/Seoul"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

# Cookies are prefixed by environment so TEST/STAGING/PROD never share a session.
_COOKIE_PREFIX = f"aibw_{APP_ENV.lower()}"
SESSION_COOKIE_NAME = f"{_COOKIE_PREFIX}_sessionid"
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "Lax"
CSRF_COOKIE_NAME = f"{_COOKIE_PREFIX}_csrftoken"
CSRF_COOKIE_HTTPONLY = False  # the frontend reads it and echoes it in X-CSRFToken
CSRF_COOKIE_SAMESITE = "Lax"
CSRF_HEADER_NAME = "HTTP_X_CSRFTOKEN"
CSRF_FAILURE_VIEW = "shared.errors.csrf_failure_view"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework.authentication.SessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "EXCEPTION_HANDLER": "shared.errors.exception_handler",
}

# django.request would log every 4xx as WARNING, duplicating RequestLogMiddleware, so it is
# raised to ERROR: only 5xx from non-DRF views (which carry the trace id) are kept.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"json": {"()": "shared.logging.JsonFormatter"}},
    "handlers": {
        "stdout": {
            "class": "logging.StreamHandler",
            "stream": "ext://sys.stdout",
            "formatter": "json",
        },
        # A11 log table (MODULE_CONTRACTS 20.3); never raises, drops and counts on overload.
        "db": {"class": "apps.adminops.logsink.DbLogHandler", "level": "INFO"},
    },
    "root": {"handlers": ["stdout", "db"], "level": "INFO"},
    "loggers": {
        "django": {"handlers": ["stdout", "db"], "level": "INFO", "propagate": False},
        "django.request": {"handlers": ["stdout", "db"], "level": "ERROR", "propagate": False},
        "apps": {"handlers": ["stdout", "db"], "level": "INFO", "propagate": False},
        "shared": {"handlers": ["stdout", "db"], "level": "INFO", "propagate": False},
    },
}
# A11 monitoring (MODULE_CONTRACTS 20): log sink mode thread|sync|off, processes expected to
# send heartbeats, and hours after which the last successful backup counts as stale.
AIBW_LOG_DB_MODE = os.environ.get("AIBW_LOG_DB_MODE", "thread")
AIBW_EXPECTED_PROCESSES = os.environ.get(
    "AIBW_EXPECTED_PROCESSES", "worker,sync_scheduler,asset_scheduler"
)
AIBW_BACKUP_STALE_HOURS = int(os.environ.get("AIBW_BACKUP_STALE_HOURS", "36"))

# --- AI Blog Workspace runtime settings. Modules read these via django.conf.settings,
# never os.environ directly. (PLAN.md section 3, MODULE_CONTRACTS 7 and 12)
AIBW_PUBLIC_ORIGIN = os.environ.get("AIBW_PUBLIC_ORIGIN", "http://127.0.0.1:18580").rstrip("/")
AIBW_EXTERNAL_MODE = validate_external_mode(APP_ENV, os.environ.get("AIBW_EXTERNAL_MODE"))
AIBW_TOKEN_ENC_KEYS = load_token_keys(os.environ)
AIBW_GOOGLE_CLIENT_ID = os.environ.get("AIBW_GOOGLE_CLIENT_ID", "")
AIBW_GOOGLE_CLIENT_SECRET = read_secret(
    APP_ENV, os.environ, "AIBW_GOOGLE_CLIENT_SECRET", required=False
)
AIBW_GITHUB_CLIENT_ID = os.environ.get("AIBW_GITHUB_CLIENT_ID", "")
AIBW_GITHUB_CLIENT_SECRET = read_secret(
    APP_ENV, os.environ, "AIBW_GITHUB_CLIENT_SECRET", required=False
)
# Local file storage root: uploaded assets, fake external stores (TEST), temp files.
AIBW_DATA_DIR = Path(os.environ.get("AIBW_DATA_DIR", str(BASE_DIR / "var")))
# Shared TypeScript converter (A04), run as a Node subprocess (AUD-02).
AIBW_NODE_BIN = os.environ.get("AIBW_NODE_BIN", "node")
AIBW_CONVERTER_CLI = os.environ.get(
    "AIBW_CONVERTER_CLI", str(BASE_DIR.parent / "packages" / "converter" / "dist" / "cli.mjs")
)
# The RAG service behind "내 글에 물어보기" (A13), reachable inside of Compose only. Empty: off.
AIBW_RAG_URL = os.environ.get("AIBW_RAG_URL", "http://rag:8591")

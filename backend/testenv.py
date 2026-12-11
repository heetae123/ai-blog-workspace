"""Test-only environment defaults (throwaway loopback DB; not secrets).

Loaded as an early pytest plugin (`-p testenv`) because pytest-django imports the Django
settings before conftest.py is collected.
"""

import os

os.environ.setdefault("APP_ENV", "TEST")
os.environ.setdefault("DJANGO_SECRET_KEY", "test-only-not-a-secret")
os.environ.setdefault("POSTGRES_HOST", "127.0.0.1")
os.environ.setdefault("POSTGRES_PORT", "55480")
os.environ.setdefault("POSTGRES_DB", "aibw_test")
os.environ.setdefault("POSTGRES_USER", "aibw_test")
os.environ.setdefault("POSTGRES_PASSWORD", "aibw-test-only")
# Throwaway Fernet key for tests only (base64 of a fixed 32-byte string; not a secret).
os.environ.setdefault("AIBW_TOKEN_ENC_KEYS", "YWlidy10ZXN0LW9ubHktZmVybmV0LWtleS0wMDAwMDA=")
os.environ.setdefault("AIBW_EXTERNAL_MODE", "fake")
# The DB log handler is wired into LOGGING; unit tests build their own sync handlers (tests/a11),
# so the global one stays off to keep background DB connections out of test DB setup/teardown.
os.environ.setdefault("AIBW_LOG_DB_MODE", "off")

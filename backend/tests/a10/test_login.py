"""A10-R01 login, logout, CSRF, sessions, rate limit; A10-R02 inactive/unauthenticated access."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any
from unittest import mock

import pytest
from django.conf import settings
from django.contrib.sessions.models import Session
from django.utils import timezone

from apps.accounts.models import LoginFailure, User
from tests.a10.helpers import BASE, PASSWORD, Api, logged_in, make_user
from tests.helpers import assert_error_body, assert_matches


def test_csrf_endpoint_sets_cookie_and_matches_schema() -> None:
    """A10-R01: GET /auth/csrf returns the token, sets the cookie, no-store."""
    api = Api()
    resp = api.get(f"{BASE}/csrf")
    body = assert_matches(resp, "CsrfToken.json")
    assert body["header_name"] == "X-CSRFToken"
    assert settings.CSRF_COOKIE_NAME in resp.cookies
    assert resp.cookies[settings.CSRF_COOKIE_NAME]["samesite"] == "Lax"
    assert not resp.cookies[settings.CSRF_COOKIE_NAME]["httponly"]
    assert resp["Cache-Control"] == "no-store"


def test_login_success_account_schema_and_cookies() -> None:
    """A10-R01: login returns Account, HttpOnly SameSite=Lax session cookie, no Secure."""
    user = make_user()
    api = Api()
    resp = api.login(user.email.upper())  # emails are case-insensitive
    body = assert_matches(resp, "Account.json")
    assert body["email"] == user.email and body["role"] == "ADMIN" and body["has_password"]
    assert body["google_login_linked"] is False and body["last_login_at"] is not None
    cookie = resp.cookies[settings.SESSION_COOKIE_NAME]
    assert cookie["httponly"] and cookie["samesite"] == "Lax" and not cookie["secure"]
    assert settings.SESSION_COOKIE_NAME.startswith("aibw_test_")
    assert_matches(api.get(f"{BASE}/me"), "Account.json")


def test_login_requires_csrf_even_for_anonymous_post() -> None:
    """A10-R01: CSRF missing on login -> 403 CSRF_FAILED (the view checks it itself)."""
    user = make_user()
    api = Api()
    payload = {"email": user.email, "password": PASSWORD}
    missing = api.post(f"{BASE}/login", payload, csrf=False)
    assert_error_body(missing, "CSRF_FAILED", 403)
    wrong = api.post(f"{BASE}/login", payload, csrf="x" * 64)
    assert_error_body(wrong, "CSRF_FAILED", 403)
    assert not LoginFailure.objects.exists()  # CSRF failures never reach the password check


def test_login_rotates_session_and_csrf_and_sets_14_day_expiry() -> None:
    """A10-R01: session key and CSRF token change at login; absolute 14 day expiry."""
    user = make_user()
    api = Api()
    pre = api.client.session
    pre["anon"] = 1
    pre.save()
    old_key = pre.session_key
    assert old_key is not None
    api.client.cookies[settings.SESSION_COOKIE_NAME] = old_key
    old_csrf = api.csrf()
    old_cookie = api.client.cookies[settings.CSRF_COOKIE_NAME].value
    resp = api.post(f"{BASE}/login", {"email": user.email, "password": PASSWORD}, csrf=old_csrf)
    assert resp.status_code == 200
    new_key = api.session_key()
    assert new_key and new_key != old_key
    assert not Session.objects.filter(session_key=old_key).exists()
    assert api.client.cookies[settings.CSRF_COOKIE_NAME].value != old_cookie
    remaining = Session.objects.get(session_key=new_key).expire_date - timezone.now()
    assert timedelta(days=13, hours=23) < remaining <= timedelta(days=14)


def test_logout_flushes_session_and_requires_csrf() -> None:
    """A10-R01: logout 204 deletes the server session; without CSRF it is refused."""
    api, _ = logged_in()
    key = api.session_key()
    assert_error_body(api.post(f"{BASE}/logout", csrf=False), "CSRF_FAILED", 403)
    assert api.get(f"{BASE}/me").status_code == 200
    resp = api.post(f"{BASE}/logout")
    assert resp.status_code == 204 and resp.content == b""
    assert not Session.objects.filter(session_key=key).exists()
    assert_error_body(api.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    assert_error_body(api.post(f"{BASE}/logout"), "AUTH_REQUIRED", 401)


def test_me_does_not_set_csrf_cookie_and_needs_login() -> None:
    """A10-R01/R02: /auth/me is 401 anonymous and never plants a CSRF cookie."""
    api = Api()
    resp = api.get(f"{BASE}/me")
    assert_error_body(resp, "AUTH_REQUIRED", 401)
    assert settings.CSRF_COOKIE_NAME not in resp.cookies
    api2, _ = logged_in()
    resp2 = api2.get(f"{BASE}/me")
    assert resp2.status_code == 200 and settings.CSRF_COOKIE_NAME not in resp2.cookies


def test_failures_are_indistinguishable() -> None:
    """A10-R01: wrong password, unknown email and inactive account give the same 401."""
    user = make_user("a@example.com")
    inactive = make_user("off@example.com", admin=False)
    inactive.is_active = False
    inactive.save()
    api = Api()
    bodies = []
    for email, password in [
        (user.email, "wrong-password-123"),
        ("nobody@example.com", PASSWORD),
        (inactive.email, PASSWORD),
    ]:
        resp = api.login(email, password)
        body = assert_error_body(resp, "A10_INVALID_CREDENTIALS", 401)
        bodies.append({k: v for k, v in body.items() if k != "trace_id"})
        assert settings.SESSION_COOKIE_NAME not in resp.cookies
    assert bodies[0] == bodies[1] == bodies[2]


def test_unknown_email_still_runs_a_password_hash() -> None:
    """A10-R01: constant-time-ish failure: a hash is computed for emails that do not exist."""
    api = Api()
    with mock.patch("apps.accounts.authn.check_password") as hasher:
        resp = api.login("ghost@example.com")
    assert resp.status_code == 401
    hasher.assert_called_once()


def test_login_validation_errors() -> None:
    """A10-R01: malformed bodies are 422, not counted as failures."""
    api = Api()
    for payload in [
        {},
        {"email": "x"},
        {"email": "a@b.co"},
        {"email": "a@b.co", "password": ""},
        {"email": "a@b.co", "password": "x" * 129},
        {"email": "a@b.co", "password": "x", "extra": 1},
        {"email": "a@b.co", "password": 123},
    ]:
        resp = api.post(f"{BASE}/login", payload)
        assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert not LoginFailure.objects.exists()


def test_rate_limit_per_email_429_with_retry_after() -> None:
    """A10-R01: 5 failures lock the email for 15 minutes, even for the right password."""
    user = make_user()
    api = Api()
    for _ in range(5):
        assert_error_body(
            api.login(user.email, "wrong-password-123"), "A10_INVALID_CREDENTIALS", 401
        )
    locked = api.login(user.email, PASSWORD)
    assert_error_body(locked, "RATE_LIMITED", 429)
    assert 800 <= int(locked["Retry-After"]) <= 901
    assert settings.SESSION_COOKIE_NAME not in locked.cookies
    # other emails are not affected by the per-email lock
    other = make_user("other@example.com", admin=False)
    assert api.login(other.email).status_code == 200
    # 16 minutes later the lock is gone
    LoginFailure.objects.update(created_at=timezone.now() - timedelta(minutes=16))
    assert api.login(user.email, PASSWORD).status_code == 200


def test_rate_limit_applies_to_unknown_emails_and_resets_on_success() -> None:
    """A10-R01: unknown emails are limited too; a success clears the counter."""
    api = Api()
    for _ in range(5):
        api.login("ghost@example.com")
    assert_error_body(api.login("ghost@example.com"), "RATE_LIMITED", 429)
    user = make_user()
    for _ in range(4):
        api.login(user.email, "wrong-password-123")
    assert api.login(user.email).status_code == 200
    assert not LoginFailure.objects.filter(email=user.email).exists()


def test_global_rate_limit_blocks_every_login_for_5_minutes() -> None:
    """A10-R01: 30 failures in 15 minutes lock all logins for 5 minutes."""
    user = make_user()
    LoginFailure.objects.bulk_create([LoginFailure(email=f"bot{i}@example.com") for i in range(30)])
    api = Api()
    blocked = api.login(user.email, PASSWORD)
    assert_error_body(blocked, "RATE_LIMITED", 429)
    assert 1 <= int(blocked["Retry-After"]) <= 301
    LoginFailure.objects.update(created_at=timezone.now() - timedelta(minutes=6))
    assert api.login(user.email, PASSWORD).status_code == 200


def test_inactive_users_existing_session_is_rejected() -> None:
    """A10-R02: deactivating an account ends its sessions on the next request."""
    api, user = logged_in()
    assert api.get(f"{BASE}/me").status_code == 200
    User.objects.filter(pk=user.pk).update(is_active=False)
    assert_error_body(api.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    assert_error_body(api.login(user.email), "A10_INVALID_CREDENTIALS", 401)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", f"{BASE}/me"),
        ("post", f"{BASE}/logout"),
        ("post", f"{BASE}/password"),
        ("get", f"{BASE}/preferences"),
        ("patch", f"{BASE}/preferences"),
        ("get", f"{BASE}/connections"),
        ("post", f"{BASE}/connections/github/start"),
        ("delete", f"{BASE}/connections/github"),
    ],
)
def test_protected_endpoints_need_a_session(method: str, path: str) -> None:
    """A10-R02: every session-protected operation answers 401 AUTH_REQUIRED anonymously."""
    api = Api()
    send: Any = getattr(api, method)
    resp = send(path, {}) if method in ("post", "patch") else send(path)
    assert_error_body(resp, "AUTH_REQUIRED", 401)


def test_response_never_contains_password_material() -> None:
    """A10-R01: no hash or password in account responses."""
    api, user = logged_in()
    raw = api.get(f"{BASE}/me").content.decode()
    assert 'password"' not in raw.replace("has_password", "")
    assert user.password not in raw
    assert json.loads(raw)["id"] == str(user.pk)

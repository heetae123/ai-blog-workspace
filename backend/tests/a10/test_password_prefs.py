"""A10-R01 password change; A10-R02 owner isolation; A10-R04 preferences."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

import pytest
from django.contrib.sessions.models import Session
from django.utils import timezone

from apps.accounts.models import LoginFailure, User, UserPreferences
from tests.a10.helpers import BASE, PASSWORD, Api, logged_in, make_user
from tests.helpers import assert_error_body, assert_matches

NEW_PASSWORD = "an-entirely-new-secret-42"


def test_password_change_kills_other_sessions_keeps_current() -> None:
    """A10-R01: other sessions die, the current one survives with a rotated key and same expiry."""
    api_a, user = logged_in()
    api_b = Api()
    assert api_b.login(user.email).status_code == 200
    key_before = api_a.session_key()
    expiry_before = Session.objects.get(session_key=key_before).expire_date
    resp = api_a.post(
        f"{BASE}/password", {"current_password": PASSWORD, "new_password": NEW_PASSWORD}
    )
    assert resp.status_code == 204 and resp.content == b""
    assert api_a.session_key() != key_before
    assert api_a.get(f"{BASE}/me").status_code == 200
    assert_error_body(api_b.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    expiry_after = Session.objects.get(session_key=api_a.session_key()).expire_date
    assert expiry_after <= expiry_before + timedelta(seconds=5)  # no extension
    assert Api().login(user.email, PASSWORD).status_code == 401
    assert Api().login(user.email, NEW_PASSWORD).status_code == 200


def test_password_change_wrong_current_is_401_and_counted() -> None:
    """A10-R01: wrong current_password -> 401 A10_INVALID_CREDENTIALS, counted by the limit."""
    api, user = logged_in()
    for _ in range(5):
        resp = api.post(
            f"{BASE}/password",
            {"current_password": "wrong-password-123", "new_password": NEW_PASSWORD},
        )
        assert_error_body(resp, "A10_INVALID_CREDENTIALS", 401)
    assert LoginFailure.objects.filter(email=user.email).count() == 5
    locked = api.post(
        f"{BASE}/password", {"current_password": PASSWORD, "new_password": NEW_PASSWORD}
    )
    assert_error_body(locked, "RATE_LIMITED", 429)
    assert "Retry-After" in locked


@pytest.mark.parametrize(
    "new_password",
    ["short-1", "x" * 129, "12345678901234", "password1234", PASSWORD, "owner@example.com"],
)
def test_password_policy_violations(new_password: str) -> None:
    """A10-R01: length, Django validators and 'same as current' -> 422 A10_PASSWORD_POLICY."""
    api, _ = logged_in()
    resp = api.post(
        f"{BASE}/password", {"current_password": PASSWORD, "new_password": new_password}
    )
    body = assert_error_body(resp, "A10_PASSWORD_POLICY", 422)
    assert body["details"]["fields"]["new_password"]


def test_password_change_requires_csrf_and_valid_body() -> None:
    """A10-R01: CSRF header and strict body."""
    api, _ = logged_in()
    good = {"current_password": PASSWORD, "new_password": NEW_PASSWORD}
    assert_error_body(api.post(f"{BASE}/password", good, csrf=False), "CSRF_FAILED", 403)
    for bad in [{}, {"current_password": PASSWORD}, {**good, "x": 1}, {**good, "new_password": 5}]:
        assert_error_body(api.post(f"{BASE}/password", bad), "VALIDATION_FAILED", 422)


# --- preferences (A10-R04) --------------------------------------------------------------


def test_preferences_defaults_created_lazily() -> None:
    """A10-R04: defaults theme=system, language=ko, font_scale=1.0, notifications=true."""
    api, user = logged_in()
    assert not UserPreferences.objects.filter(user=user).exists()
    body = assert_matches(api.get(f"{BASE}/preferences"), "Preferences.json")
    assert body == {"theme": "system", "language": "ko", "font_scale": 1.0, "notifications": True}
    assert UserPreferences.objects.filter(user=user).count() == 1


def test_preferences_patch_persists_and_other_device_sees_it() -> None:
    """A10-R04: saved values are restored on another device (new session)."""
    api, user = logged_in()
    resp = api.patch(
        f"{BASE}/preferences",
        {"theme": "dark", "font_scale": 1.25, "notifications": False, "language": "en"},
    )
    body = assert_matches(resp, "Preferences.json")
    assert body == {"theme": "dark", "language": "en", "font_scale": 1.25, "notifications": False}
    other_device = Api()
    other_device.login(user.email)
    assert_matches(other_device.get(f"{BASE}/preferences"), "Preferences.json")
    assert other_device.get(f"{BASE}/preferences").json()["theme"] == "dark"
    partial = assert_matches(
        api.patch(f"{BASE}/preferences", {"theme": "light"}), "Preferences.json"
    )
    assert partial["theme"] == "light" and partial["font_scale"] == 1.25
    reset = {"theme": "system", "language": "ko", "font_scale": 1.0, "notifications": True}
    assert assert_matches(api.patch(f"{BASE}/preferences", reset), "Preferences.json") == reset
    assert_matches(api.patch(f"{BASE}/preferences", {}), "Preferences.json")


@pytest.mark.parametrize(
    "payload",
    [
        {"theme": "neon"},
        {"language": "fr"},
        {"font_scale": 0.79},
        {"font_scale": 1.51},
        {"font_scale": "1.0"},
        {"font_scale": True},
        {"notifications": "yes"},
        {"notifications": 1},
        {"unknown": 1},
        {"theme": None},
    ],
)
def test_preferences_invalid_values_are_422(payload: dict[str, Any]) -> None:
    """A10-R04: invalid values and unknown fields -> 422, nothing stored."""
    api, user = logged_in()
    assert_error_body(api.patch(f"{BASE}/preferences", payload), "VALIDATION_FAILED", 422)
    assert not UserPreferences.objects.filter(user=user, theme="neon").exists()


def test_preferences_boundaries_accepted() -> None:
    """A10-R04: 0.8 and 1.5 are inside the range."""
    api, _ = logged_in()
    for scale in (0.8, 1.5):
        body = assert_matches(
            api.patch(f"{BASE}/preferences", {"font_scale": scale}), "Preferences.json"
        )
        assert body["font_scale"] == scale


def test_preferences_patch_needs_csrf() -> None:
    """A10-R04: unsafe method without CSRF is refused."""
    api, _ = logged_in()
    assert_error_body(
        api.patch(f"{BASE}/preferences", {"theme": "dark"}, csrf=False), "CSRF_FAILED", 403
    )


def test_preferences_are_per_user() -> None:
    """A10-R02: one user cannot see or change another user's preferences."""
    api_a, _ = logged_in(make_user("a@example.com"))
    api_b, _ = logged_in(make_user("b@example.com", admin=False))
    api_a.patch(f"{BASE}/preferences", {"theme": "dark"})
    assert api_b.get(f"{BASE}/preferences").json()["theme"] == "system"
    assert User.objects.count() == 2 and UserPreferences.objects.count() == 1 + 1


def test_connections_list_is_three_fixed_items() -> None:
    """A10-R03: always GOOGLE_LOGIN, GOOGLE_DRIVE, GITHUB; NOT_CONNECTED with null fields."""
    api, _ = logged_in()
    body = assert_matches(api.get(f"{BASE}/connections"), "ConnectionPage.json")
    assert [i["provider"] for i in body["items"]] == ["GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB"]
    assert body["next_cursor"] is None
    for item in body["items"]:
        assert item == {
            "provider": item["provider"],
            "connected": False,
            "last_checked_at": None,
            "status": "NOT_CONNECTED",
            "account_label": None,
            "scopes": [],
            "connected_at": None,
            "error_code": None,
        }


def test_timestamps_are_timezone_aware_iso() -> None:
    """A10: Account timestamps are ISO 8601 with offset."""
    api, user = logged_in()
    body = api.get(f"{BASE}/me").json()
    assert body["created_at"].endswith("+00:00")
    assert timezone.now() - datetime.fromisoformat(body["created_at"]) < timedelta(minutes=5)

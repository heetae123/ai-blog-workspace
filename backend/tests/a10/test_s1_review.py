"""S1 review fixes: login throttling (L-1, L-2), session expiry (L-4), disabled owner (L-6)."""

from __future__ import annotations

from datetime import timedelta
from unittest import mock

import pytest
from django.conf import settings
from django.contrib.sessions.models import Session
from django.utils import timezone

from apps.accounts import authn, connections
from apps.accounts.models import LoginFailure
from shared.errors import AppError
from tests.a10.helpers import PASSWORD, Api, connect, logged_in, make_user
from tests.helpers import assert_error_body


def _age(email: str, minutes: list[float]) -> None:
    """Create one failure per entry, each ``minutes`` old."""
    now = timezone.now()
    for m in minutes:
        row = LoginFailure.objects.create(email=email)
        LoginFailure.objects.filter(pk=row.pk).update(created_at=now - timedelta(minutes=m))


def test_l1_spaced_failures_still_lock_the_email() -> None:
    """Five consecutive failures lock even when they are 4 minutes apart (no sliding window)."""
    user = make_user()
    _age(user.email, [16.5, 12.5, 8.5, 4.5, 0.5])
    assert_error_body(Api().login(user.email, PASSWORD), "RATE_LIMITED", 429)


def test_l1_failure_is_recorded_and_login_attempts_are_serialised() -> None:
    """The check/hash/record sequence runs under a per-email advisory lock inside a transaction."""
    user = make_user()
    with mock.patch.object(authn, "_serialised", wraps=authn._serialised) as spy:
        assert Api().login(user.email, "wrong-password-123").status_code == 401
    assert spy.call_count == 1
    assert LoginFailure.objects.filter(email=user.email).count() == 1


def test_l2_global_lock_does_not_relock_after_it_ends() -> None:
    """After the 5 minute lock ends, one more typo does not start another global lock."""
    user = make_user()
    LoginFailure.objects.bulk_create([LoginFailure(email=f"bot{i}@example.com") for i in range(30)])
    LoginFailure.objects.update(created_at=timezone.now() - timedelta(minutes=6))
    api = Api()
    assert_error_body(
        api.login("typo@example.com", "wrong-password-123"), "A10_INVALID_CREDENTIALS", 401
    )
    assert api.login(user.email, PASSWORD).status_code == 200


def test_l4_session_expiry_is_absolute() -> None:
    """A later session write cannot move the 14 day end date: the expiry is a fixed datetime."""
    api, _ = logged_in()
    key = api.session_key()
    assert key
    first = Session.objects.get(session_key=key).expire_date
    later = timezone.now() + timedelta(days=3)
    with mock.patch("django.contrib.sessions.backends.base.timezone.now", return_value=later):
        session = api.client.session
        session["other_module_value"] = 1
        session.save()
    assert abs((Session.objects.get(session_key=key).expire_date - first).total_seconds()) < 2
    assert settings.SESSION_COOKIE_NAME in api.client.cookies


def test_l6_disabled_user_gets_no_access_token() -> None:
    api, user = logged_in()
    connect(api, "github")
    assert connections.get_access_token(user.pk, "GITHUB")
    user.is_active = False
    user.save(update_fields=["is_active"])
    with pytest.raises(AppError) as info:
        connections.get_access_token(user.pk, "GITHUB")
    assert info.value.code == "PERMISSION_DENIED"

"""S5 additions to A10 (MODULE_CONTRACTS 19.7): connection_summary, is_admin, list_admin_ids,
and the quarantine_connections command (21.6)."""

from __future__ import annotations

import io
import uuid
from datetime import timedelta
from typing import Any

from django.core.management import call_command
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.interfaces import (
    connection_summary,
    get_user,
    is_admin,
    list_admin_ids,
)
from apps.accounts.models import ExternalConnection, OAuthState, User
from apps.accounts.oauth.fake_provider import FakeAdapter


def _user(email: str, **kw: Any) -> User:
    return User.objects.create_user(email=email, password="pw-for-test-1", **kw)


def _connect(user: User, provider: str, status: str = "CONNECTED") -> ExternalConnection:
    return ExternalConnection.objects.create(
        user=user,
        provider=provider,
        status=status,
        access_token_enc=crypto.encrypt("access-token-value"),
        refresh_token_enc=crypto.encrypt("refresh-token-value"),
        connected_at=timezone.now(),
    )


def test_a10_s5_connection_summary_counts_active_users_per_status() -> None:
    one, two, three = _user("a@example.com"), _user("b@example.com"), _user("c@example.com")
    gone = _user("gone@example.com")
    _connect(one, "GITHUB")
    _connect(two, "GITHUB", "REAUTH_REQUIRED")
    _connect(three, "GOOGLE_DRIVE", "ERROR")
    _connect(gone, "GITHUB")
    User.objects.filter(pk=gone.pk).update(is_active=False)  # inactive users are not counted
    summary = {s.provider: s for s in connection_summary()}
    assert set(summary) == {"GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB"}
    github = summary["GITHUB"]
    assert (github.connected, github.reauth_required, github.error, github.not_connected) == (
        1,
        1,
        0,
        1,
    )
    drive = summary["GOOGLE_DRIVE"]
    assert (drive.connected, drive.reauth_required, drive.error, drive.not_connected) == (
        0,
        0,
        1,
        2,
    )


def test_a10_s5_connection_summary_without_users_is_all_zero() -> None:
    assert all(
        (s.connected, s.reauth_required, s.error, s.not_connected) == (0, 0, 0, 0)
        for s in connection_summary()
    )


def test_a10_s5_is_admin_and_list_admin_ids() -> None:
    admin = User.objects.create_superuser(email="root@example.com", password="pw-for-test-9")
    second = User.objects.create_superuser(email="root2@example.com", password="pw-for-test-9")
    plain = _user("plain@example.com")
    User.objects.filter(pk=second.pk).update(is_active=False)
    assert is_admin(admin.pk) is True
    assert is_admin(plain.pk) is False
    assert is_admin(second.pk) is False  # inactive admin is not an admin
    assert is_admin(uuid.uuid4()) is False
    assert list_admin_ids() == [admin.pk]


def test_a10_s5_get_user() -> None:
    plain = _user("plain@example.com")
    found = get_user(plain.pk)
    assert found is not None and found.email == "plain@example.com" and found.active is True
    assert get_user(uuid.uuid4()) is None


def test_a10_s5_quarantine_connections_deletes_credentials_without_calling_providers() -> None:
    one, two = _user("a@example.com"), _user("b@example.com")
    _connect(one, "GITHUB")
    _connect(one, "GOOGLE_DRIVE")
    _connect(two, "GITHUB", "REAUTH_REQUIRED")
    login = ExternalConnection.objects.create(
        user=one, provider="GOOGLE_LOGIN", subject="sub-1", connected_at=timezone.now()
    )
    OAuthState.objects.create(
        state_hash="h" * 64,
        provider="GITHUB",
        flow="CONNECT",
        user=one,
        session_key="s",
        code_verifier_enc=crypto.encrypt("verifier"),
        return_to="/settings/connections",
        expires_at=timezone.now() + timedelta(minutes=5),
    )
    out = io.StringIO()
    call_command("quarantine_connections", stdout=out)
    assert "connections=3" in out.getvalue() and "oauth_states=1" in out.getvalue()
    assert not ExternalConnection.objects.exclude(provider="GOOGLE_LOGIN").exists()
    assert not OAuthState.objects.exists()
    assert FakeAdapter.revoked == []  # no provider call was made
    assert ExternalConnection.objects.filter(pk=login.pk).exists()  # sign-in link keeps no token
    assert User.objects.count() == 2  # accounts are untouched
    again = io.StringIO()
    call_command("quarantine_connections", stdout=again)  # idempotent
    assert "connections=0" in again.getvalue()

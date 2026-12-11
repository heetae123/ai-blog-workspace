"""A10-R03: token encryption, refresh, status reports, re-authentication, key rotation."""

from __future__ import annotations

from datetime import timedelta
from io import StringIO

import pytest
from cryptography.fernet import Fernet
from django.conf import settings
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.interfaces import (
    connection_status,
    get_access_token,
    report_connection_result,
)
from apps.accounts.models import ExternalConnection, OAuthState, User
from apps.accounts.oauth.fake_provider import FakeAdapter
from shared.errors import AppError
from tests.a10.helpers import BASE, Api, connect, logged_in
from tests.helpers import assert_matches


def connected_drive(label: str = "tester") -> tuple[Api, User]:
    api, user = logged_in()
    connect(api, "google_drive", code=f"fake:{label}")
    return api, user


def row_of(user: User, provider: str = "GOOGLE_DRIVE") -> ExternalConnection:
    return ExternalConnection.objects.get(user=user, provider=provider)


def raises(code: str, status: int, user: User, provider: str = "GOOGLE_DRIVE") -> None:
    with pytest.raises(AppError) as err:
        get_access_token(user.pk, provider)  # type: ignore[arg-type]
    assert err.value.code == code and err.value.http_status == status


def test_tokens_are_encrypted_at_rest_and_decrypt_back() -> None:
    """A10-R03: DB columns hold Fernet ciphertext, never the plaintext."""
    _, user = connected_drive()
    row = row_of(user)
    token = get_access_token(user.pk, "GOOGLE_DRIVE")
    for column in (row.access_token_enc, row.refresh_token_enc):
        assert column.startswith("gAAAA") and "fake-" not in column
    assert crypto.decrypt(row.access_token_enc) == token
    assert crypto.encrypt("x") != crypto.encrypt("x")  # random IV
    with pytest.raises(crypto.TokenDecryptError):
        crypto.decrypt("not-a-token")


def test_get_access_token_refreshes_60_seconds_before_expiry() -> None:
    """A10-R03: refresh happens once when the token expires within 60 seconds."""
    _, user = connected_drive()
    first = get_access_token(user.pk, "GOOGLE_DRIVE")
    ExternalConnection.objects.update(expires_at=timezone.now() + timedelta(seconds=120))
    assert get_access_token(user.pk, "GOOGLE_DRIVE") == first  # still fresh
    ExternalConnection.objects.update(expires_at=timezone.now() + timedelta(seconds=59))
    refreshed = get_access_token(user.pk, "GOOGLE_DRIVE")
    assert refreshed != first and refreshed.startswith("fake-access:tester:r")
    row = row_of(user)
    assert crypto.decrypt(row.access_token_enc) == refreshed
    assert row.expires_at and row.expires_at - timezone.now() > timedelta(minutes=50)
    assert row.status == "CONNECTED"
    assert get_access_token(user.pk, "GOOGLE_DRIVE") == refreshed  # not refreshed twice


def test_short_lived_token_is_refreshed_on_first_use() -> None:
    """A10-R03: a 30 second token (inside the 60 second margin) refreshes immediately."""
    _, user = connected_drive("tester-short")
    assert get_access_token(user.pk, "GOOGLE_DRIVE").startswith("fake-access:tester-short:r")


def test_refresh_invalid_grant_requires_reauth() -> None:
    """A10-R03: invalid_grant -> REAUTH_REQUIRED; the credential is no longer used."""
    api, user = connected_drive("tester-refresh-invalid")
    ExternalConnection.objects.update(expires_at=timezone.now())
    raises("A10_CONNECTION_REAUTH_REQUIRED", 409, user)
    view = connection_status(user.pk, "GOOGLE_DRIVE")
    assert view.status == "REAUTH_REQUIRED" and not view.connected
    assert view.error_code == "A10_CONNECTION_REAUTH_REQUIRED"
    raises("A10_CONNECTION_REAUTH_REQUIRED", 409, user)  # stays unusable
    page = assert_matches(api.get(f"{BASE}/connections"), "ConnectionPage.json")
    drive = next(i for i in page["items"] if i["provider"] == "GOOGLE_DRIVE")
    assert drive["status"] == "REAUTH_REQUIRED" and drive["connected"] is False
    assert drive["error_code"] == "A10_CONNECTION_REAUTH_REQUIRED"
    connect(api, "google_drive")  # reconnecting is the only way back
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "CONNECTED"
    assert row_of(user).error_code is None


def test_transient_refresh_failure_is_error_then_recovers() -> None:
    """A10-R03: a network style failure keeps the credential and sets ERROR; OK report heals."""
    api, user = connected_drive("tester-refresh-down")
    ExternalConnection.objects.update(expires_at=timezone.now())
    raises("EXTERNAL_SERVICE_ERROR", 502, user)
    view = connection_status(user.pk, "GOOGLE_DRIVE")
    assert view.status == "ERROR" and view.error_code == "A10_OAUTH_EXCHANGE_FAILED"
    assert row_of(user).refresh_token_enc  # kept
    page = assert_matches(api.get(f"{BASE}/connections"), "ConnectionPage.json")
    assert next(i for i in page["items"] if i["provider"] == "GOOGLE_DRIVE")["status"] == "ERROR"
    report_connection_result(user.pk, "GOOGLE_DRIVE", "OK")
    healed = connection_status(user.pk, "GOOGLE_DRIVE")
    assert healed.status == "CONNECTED" and healed.error_code is None


def test_report_connection_result_transitions() -> None:
    """A10-R03: OK / ERROR / AUTH_FAILED reports drive Connection.status (12.4)."""
    _, user = connected_drive()
    report_connection_result(user.pk, "GOOGLE_DRIVE", "ERROR", "A05_DRIVE_API_TIMEOUT")
    view = connection_status(user.pk, "GOOGLE_DRIVE")
    assert (view.status, view.error_code) == ("ERROR", "A05_DRIVE_API_TIMEOUT")
    assert get_access_token(user.pk, "GOOGLE_DRIVE")  # ERROR keeps the credential usable
    report_connection_result(user.pk, "GOOGLE_DRIVE", "ERROR", "bad code with spaces")
    assert connection_status(user.pk, "GOOGLE_DRIVE").error_code == "ERROR"
    report_connection_result(user.pk, "GOOGLE_DRIVE", "OK")
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "CONNECTED"
    report_connection_result(user.pk, "GOOGLE_DRIVE", "AUTH_FAILED")
    view = connection_status(user.pk, "GOOGLE_DRIVE")
    assert (view.status, view.error_code) == ("REAUTH_REQUIRED", "AUTH_FAILED")
    report_connection_result(user.pk, "GOOGLE_DRIVE", "OK")  # does not resurrect it
    report_connection_result(user.pk, "GOOGLE_DRIVE", "ERROR")
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "REAUTH_REQUIRED"
    raises("A10_CONNECTION_REAUTH_REQUIRED", 409, user)
    report_connection_result(user.pk, "GITHUB", "OK")  # no credential: nothing happens
    assert connection_status(user.pk, "GITHUB").status == "NOT_CONNECTED"


def test_never_connected_and_login_provider() -> None:
    """A10-R03: A10_CONNECTION_NOT_CONNECTED for missing credentials and for GOOGLE_LOGIN."""
    user = logged_in()[1]
    raises("A10_CONNECTION_NOT_CONNECTED", 409, user, "GITHUB")
    raises("A10_CONNECTION_NOT_CONNECTED", 409, user, "GOOGLE_LOGIN")
    view = connection_status(user.pk, "GITHUB")
    assert (view.status, view.connected, view.scopes, view.account_label) == (
        "NOT_CONNECTED",
        False,
        (),
        None,
    )


def test_lost_encryption_key_means_reauth_required() -> None:
    """A10-R03: undecryptable tokens (key lost) -> REAUTH_REQUIRED, reconnect to recover."""
    _, user = connected_drive()
    with override_settings(AIBW_TOKEN_ENC_KEYS=[Fernet.generate_key().decode()]):
        raises("A10_CONNECTION_REAUTH_REQUIRED", 409, user)
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "REAUTH_REQUIRED"


def test_rotate_token_keys_round_trip() -> None:
    """A10-R03: after rotation the old key can be dropped and tokens still decrypt."""
    api, user = connected_drive()
    connect(api, "github")
    old_keys = list(settings.AIBW_TOKEN_ENC_KEYS)
    started = api.start("google_drive").json()["authorization_url"]
    before = {c.provider: c.access_token_enc for c in ExternalConnection.objects.all()}
    verifier_before = OAuthState.objects.get(used_at=None).code_verifier_enc
    token_before = get_access_token(user.pk, "GOOGLE_DRIVE")
    new_key = Fernet.generate_key().decode()
    with override_settings(AIBW_TOKEN_ENC_KEYS=[new_key, *old_keys]):  # new key first
        out = StringIO()
        call_command("rotate_token_keys", stdout=out)
        assert "rotated=2" in out.getvalue()
    after = {c.provider: c.access_token_enc for c in ExternalConnection.objects.all()}
    assert after["GOOGLE_DRIVE"] != before["GOOGLE_DRIVE"]
    assert after["GITHUB"] != before["GITHUB"]
    assert OAuthState.objects.get(used_at=None).code_verifier_enc != verifier_before
    with override_settings(AIBW_TOKEN_ENC_KEYS=[new_key]):  # old key removed
        assert get_access_token(user.pk, "GOOGLE_DRIVE") == token_before
        assert get_access_token(user.pk, "GITHUB").startswith("fake-access:tester")
        # a flow started before the rotation still completes
        assert "connected=google_drive" in api.follow(started)["Location"]
    with pytest.raises(crypto.TokenDecryptError):  # the old key alone can no longer read it
        crypto.decrypt(after["GITHUB"])


def test_rotate_token_keys_marks_undecryptable_rows() -> None:
    """A10-R03: rows encrypted with a vanished key cannot be rotated and need reconnecting."""
    _, user = connected_drive()
    with override_settings(AIBW_TOKEN_ENC_KEYS=[Fernet.generate_key().decode()]):
        out = StringIO()
        call_command("rotate_token_keys", stdout=out)
    assert "reauth_required=1" in out.getvalue()
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "REAUTH_REQUIRED"


def test_connection_scopes_and_labels_never_include_tokens() -> None:
    """A10-R03: the connections API exposes metadata only."""
    api, user = connected_drive()
    raw = api.get(f"{BASE}/connections").content.decode()
    token = get_access_token(user.pk, "GOOGLE_DRIVE")
    assert token not in raw and "gAAAA" not in raw and "refresh" not in raw


def test_disconnect_with_revoke_failure_still_deletes() -> None:
    """A10-R03: revocation is best effort; the local credential is removed regardless."""
    api, user = connected_drive()
    original = FakeAdapter.revoke

    def boom(self: FakeAdapter, token: str) -> None:
        raise RuntimeError("provider down")

    FakeAdapter.revoke = boom  # type: ignore[method-assign]
    try:
        assert api.delete(f"{BASE}/connections/google_drive").status_code == 204
    finally:
        FakeAdapter.revoke = original  # type: ignore[method-assign]
    assert not ExternalConnection.objects.filter(user=user).exists()


def test_refresh_without_provider_configuration_is_reported() -> None:
    """A10-R03: refreshing while the provider is not configured keeps the credential (ERROR)."""
    _, user = connected_drive()
    ExternalConnection.objects.update(expires_at=timezone.now())
    with override_settings(AIBW_EXTERNAL_MODE="real", AIBW_GOOGLE_CLIENT_ID=""):
        raises("A10_OAUTH_NOT_CONFIGURED", 503, user)
    assert connection_status(user.pk, "GOOGLE_DRIVE").status == "ERROR"

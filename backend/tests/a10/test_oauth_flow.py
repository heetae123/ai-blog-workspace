"""A10-R01/R03/R05: OAuth start and callback through real HTTP calls with the fake adapter."""

from __future__ import annotations

import hashlib
import json
import urllib.parse
from datetime import timedelta

import pytest
from django.contrib.sessions.models import Session
from django.test import override_settings
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.interfaces import get_access_token
from apps.accounts.models import ExternalConnection, OAuthState, User
from apps.accounts.oauth.fake_provider import FakeAdapter
from tests.a10.helpers import BASE, PASSWORD, Api, connect, logged_in, make_user
from tests.helpers import assert_error_body, assert_matches

CONN = "/settings/connections"


def location(resp: object) -> str:
    assert getattr(resp, "status_code") == 302, getattr(resp, "content")  # noqa: B009
    return str(resp["Location"])  # type: ignore[index]


def state_of(url: str) -> str:
    return urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["state"][0]


# --- start (POST) ----------------------------------------------------------------------


def test_connect_drive_full_flow_through_http() -> None:
    """A10-R01/R03: start -> fake URL -> callback -> CONNECTED with encrypted tokens."""
    api, user = logged_in()
    started = api.start("google_drive", {"return_to": "/settings/connections?tab=drive"})
    body = assert_matches(started, "OAuthStart.json")
    assert body["provider"] == "GOOGLE_DRIVE"
    state = state_of(body["authorization_url"])
    assert len(state) >= 43  # 32 random bytes, url-safe
    row = OAuthState.objects.get(state_hash=hashlib.sha256(state.encode()).hexdigest())
    assert row.flow == "CONNECT" and row.user_id == user.pk and row.provider == "GOOGLE_DRIVE"
    assert row.used_at is None and row.session_key == api.session_key()
    assert timedelta(minutes=9) < row.expires_at - timezone.now() <= timedelta(minutes=10)
    assert state not in json.dumps(list(OAuthState.objects.values_list("state_hash", "nonce")))
    verifier = crypto.decrypt(row.code_verifier_enc)
    assert row.code_verifier_enc != verifier and len(verifier) >= 43

    landing = location(api.follow(body["authorization_url"]))
    assert landing == f"{CONN}?tab=drive&connected=google_drive"

    items = assert_matches(api.get(f"{BASE}/connections"), "ConnectionPage.json")["items"]
    drive = next(i for i in items if i["provider"] == "GOOGLE_DRIVE")
    assert drive["status"] == "CONNECTED" and drive["connected"] is True
    assert drive["account_label"] == "tester@fake.example"
    assert drive["scopes"] == ["https://www.googleapis.com/auth/drive.file"]
    assert drive["error_code"] is None and drive["connected_at"] and drive["last_checked_at"]
    assert "token" not in json.dumps(items).lower()

    conn = ExternalConnection.objects.get(user=user, provider="GOOGLE_DRIVE")
    plaintext = get_access_token(user.pk, "GOOGLE_DRIVE")
    assert plaintext.startswith("fake-access:tester:")
    assert conn.access_token_enc != plaintext and conn.access_token_enc.startswith("gAAAA")
    assert "fake-refresh" not in conn.refresh_token_enc and conn.refresh_token_enc.startswith(
        "gAAAA"
    )
    assert crypto.decrypt(conn.refresh_token_enc) == "fake-refresh:tester"
    assert OAuthState.objects.get(pk=row.pk).used_at is not None


def test_connect_github_flow_and_default_return_to() -> None:
    """A10-R01: github connects with scope repo and no refresh token; default landing page."""
    api, user = logged_in()
    landing = location(connect(api, "github"))
    assert landing == f"{CONN}?connected=github"
    github = next(
        i for i in api.get(f"{BASE}/connections").json()["items"] if i["provider"] == "GITHUB"
    )
    assert github["status"] == "CONNECTED" and github["scopes"] == ["repo"]
    assert github["account_label"] == "tester"
    conn = ExternalConnection.objects.get(user=user, provider="GITHUB")
    assert (
        conn.refresh_token_enc == "" and conn.expires_at is None
    )  # OAuth App tokens do not expire


def test_start_requires_session_csrf_and_known_provider() -> None:
    """A10-R01: no CSRF -> 403, anonymous -> 401, unknown provider -> 404 (no state stored)."""
    api, _ = logged_in()
    assert_error_body(api.post(f"{BASE}/connections/github/start", csrf=False), "CSRF_FAILED", 403)
    assert_error_body(api.post(f"{BASE}/connections/dropbox/start"), "NOT_FOUND", 404)
    assert_error_body(Api().post(f"{BASE}/connections/github/start"), "AUTH_REQUIRED", 401)
    assert OAuthState.objects.count() == 0


def test_start_rejects_foreign_return_to() -> None:
    """A10-R01: return_to must be a same-origin path."""
    api, _ = logged_in()
    for bad in [
        "https://evil.example/",
        "//evil.example",
        "/\\evil.example",
        "evil",
        "/a b",
        "/" + "x" * 512,
    ]:
        resp = api.start("github", {"return_to": bad})
        assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert_error_body(api.start("github", {"nope": 1}), "VALIDATION_FAILED", 422)
    assert OAuthState.objects.count() == 0


def test_start_on_another_origin_is_422_with_canonical_origin() -> None:
    """A10-R05: the callback host must equal AIBW_PUBLIC_ORIGIN (cookies are per host)."""
    api, _ = logged_in(host="localhost:18580")
    body = assert_error_body(api.start("github"), "A10_OAUTH_ORIGIN_MISMATCH", 422)
    assert body["details"]["canonical_origin"] == "http://127.0.0.1:18580"
    # a request whose Origin header is foreign never gets that far: CSRF refuses it first
    api2, _ = logged_in(make_user("o2@example.com"))
    foreign = api2.post(
        f"{BASE}/connections/github/start", None, HTTP_ORIGIN="http://localhost:18580"
    )
    assert_error_body(foreign, "CSRF_FAILED", 403)


@override_settings(AIBW_EXTERNAL_MODE="real", AIBW_GOOGLE_CLIENT_ID="", AIBW_GITHUB_CLIENT_ID="")
def test_start_without_client_config_is_503() -> None:
    """A10-R05: provider not configured -> 503 A10_OAUTH_NOT_CONFIGURED."""
    api, _ = logged_in()
    for provider in ("google_drive", "github"):
        assert_error_body(api.start(provider), "A10_OAUTH_NOT_CONFIGURED", 503)
    assert OAuthState.objects.count() == 0


@override_settings(
    AIBW_EXTERNAL_MODE="real",
    AIBW_GOOGLE_CLIENT_ID="gid.apps.googleusercontent.com",
    AIBW_GOOGLE_CLIENT_SECRET="gsecret",
    AIBW_GITHUB_CLIENT_ID="ghid",
    AIBW_GITHUB_CLIENT_SECRET="ghsecret",
)
def test_real_mode_urls_carry_pkce_and_no_secret() -> None:
    """A10-R05: real adapters build official URLs with S256 PKCE; secrets never appear."""
    api, _ = logged_in()
    drive = urllib.parse.urlsplit(api.start("google_drive").json()["authorization_url"])
    q = urllib.parse.parse_qs(drive.query)
    assert (
        f"{drive.scheme}://{drive.netloc}{drive.path}"
        == "https://accounts.google.com/o/oauth2/v2/auth"
    )
    assert q["code_challenge_method"] == ["S256"] and len(q["code_challenge"][0]) == 43
    assert q["access_type"] == ["offline"] and q["prompt"] == ["consent"]
    assert q["scope"] == ["https://www.googleapis.com/auth/drive.file"]
    assert q["redirect_uri"] == ["http://127.0.0.1:18580/api/v1/auth/oauth/google_drive/callback"]
    gh = api.start("github").json()["authorization_url"]
    assert gh.startswith("https://github.com/login/oauth/authorize?")
    assert "scope=repo" in gh and "code_challenge_method=S256" in gh
    password = make_user("p@example.com").email  # noqa: F841
    link = api.start("google_login", {"current_password": PASSWORD}).json()["authorization_url"]
    lq = urllib.parse.parse_qs(urllib.parse.urlsplit(link).query)
    assert lq["scope"] == ["openid email"] and len(lq["nonce"][0]) >= 32
    for url in (gh, link, *[api.start("google_drive").json()["authorization_url"]]):
        assert "secret" not in url


# --- callback negatives ----------------------------------------------------------------


def test_state_cannot_be_replayed() -> None:
    """A10-R01: state is single use; the replay is A10_OAUTH_STATE_INVALID."""
    api, _ = logged_in()
    url = api.start("github").json()["authorization_url"]
    assert location(api.follow(url)).endswith("connected=github")
    replay = location(api.follow(url))
    assert replay == f"{CONN}?error=A10_OAUTH_STATE_INVALID&provider=github"


def test_expired_state_is_rejected_and_no_credential_saved() -> None:
    """A10-R01: states expire after 10 minutes."""
    api, user = logged_in()
    url = api.start("github").json()["authorization_url"]
    OAuthState.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
    assert "A10_OAUTH_STATE_INVALID" in location(api.follow(url))
    assert not ExternalConnection.objects.filter(user=user).exists()


def test_state_from_another_session_cannot_be_consumed() -> None:
    """A10-R01/R02: another user's (or another browser's) session cannot consume the state."""
    api, user = logged_in()
    url = api.start("google_drive").json()["authorization_url"]
    attacker, _ = logged_in(make_user("attacker@example.com", admin=False))
    stolen = location(attacker.follow(url))
    assert stolen == f"{CONN}?error=A10_OAUTH_STATE_INVALID&provider=google_drive"
    assert not ExternalConnection.objects.exists()
    anonymous = Api()
    assert location(anonymous.follow(url)) == "/login?error=A10_OAUTH_STATE_INVALID"
    # the same user in a second browser is a different session too
    second = Api()
    second.login(user.email)
    assert "A10_OAUTH_STATE_INVALID" in location(second.follow(url))
    assert not ExternalConnection.objects.exists()
    # a mismatch does not burn the state: the rightful session still completes the flow
    assert location(api.follow(url)).endswith("connected=google_drive")


def test_state_bound_to_provider() -> None:
    """A10-R01: a state started for github is useless on the drive callback."""
    api, _ = logged_in()
    url = api.start("github").json()["authorization_url"]
    state = state_of(url)
    other = api.get(f"/api/v1/auth/oauth/google_drive/callback?state={state}&code=fake:tester")
    assert "A10_OAUTH_STATE_INVALID" in location(other)
    assert not ExternalConnection.objects.exists()


def test_callback_without_state_or_with_unknown_provider() -> None:
    """A10-R01 / 12.2 (S1 review L-3): every callback outcome is a 302 with an error code."""
    api, _ = logged_in()
    missing = f"{CONN}?error=A10_OAUTH_STATE_INVALID&provider=github"
    assert location(api.get(f"{BASE}/oauth/github/callback?code=x")) == missing
    assert location(api.get(f"{BASE}/oauth/github/callback?state=&code=x")) == missing
    unknown = api.get(f"{BASE}/oauth/dropbox/callback?state={'a' * 43}")
    assert location(unknown) == f"{CONN}?error=A10_OAUTH_STATE_INVALID"
    junk = api.get(f"{BASE}/oauth/github/callback?state={'a' * 43}&code=fake:tester")
    assert location(junk) == missing
    assert api.get(f"{BASE}/oauth/github/callback?state={'a' * 5000}").status_code == 302
    anon = Api()
    assert (
        location(anon.get(f"{BASE}/oauth/github/callback?code=x"))
        == "/login?error=A10_OAUTH_STATE_INVALID"
    )
    assert (
        location(anon.get(f"{BASE}/oauth/dropbox/callback"))
        == "/login?error=A10_OAUTH_STATE_INVALID"
    )


def test_callback_unexpected_error_is_still_a_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    """S1 review L-3: a storage race (IntegrityError) must not turn into a JSON 500."""
    from django.db import IntegrityError

    from apps.accounts import connections

    def boom(*args: object, **kwargs: object) -> None:
        raise IntegrityError("duplicate key")

    monkeypatch.setattr(connections, "save_credentials", boom)
    api, _ = logged_in()
    resp = connect(api, "github")
    assert location(resp) == f"{CONN}?error=A10_OAUTH_EXCHANGE_FAILED&provider=github"


def test_provider_denied_and_exchange_failures() -> None:
    """A10-R01: error=access_denied, exchange failure injection; nothing is stored."""
    api, user = logged_in()
    url = api.start("github").json()["authorization_url"]
    denied = api.follow(url, code="", error="access_denied")
    assert location(denied) == f"{CONN}?error=A10_OAUTH_PROVIDER_DENIED&provider=github"
    for code, expected in [
        ("fake-error:A10_OAUTH_EXCHANGE_FAILED", "A10_OAUTH_EXCHANGE_FAILED"),
        ("fake-error:SOMETHING_ELSE", "A10_OAUTH_EXCHANGE_FAILED"),
        ("totally-unknown", "A10_OAUTH_EXCHANGE_FAILED"),
    ]:
        url = api.start("github").json()["authorization_url"]
        assert location(api.follow(url, code=code)) == f"{CONN}?error={expected}&provider=github"
    url = api.start("github").json()["authorization_url"]
    neither = api.follow(url, code="")
    assert "A10_OAUTH_EXCHANGE_FAILED" in location(neither)
    assert not ExternalConnection.objects.filter(user=user).exists()


def test_insufficient_scope_marks_reauth_required_and_revokes() -> None:
    """A10-R03: a grant without the needed scope is not usable (REAUTH_REQUIRED)."""
    api, user = logged_in()
    landing = location(connect(api, "google_drive", code="fake-scope:tester"))
    assert landing == f"{CONN}?error=A10_OAUTH_SCOPE_INSUFFICIENT&provider=google_drive"
    drive = next(
        i for i in api.get(f"{BASE}/connections").json()["items"] if i["provider"] == "GOOGLE_DRIVE"
    )
    assert drive["status"] == "REAUTH_REQUIRED" and drive["connected"] is False
    assert drive["error_code"] == "A10_OAUTH_SCOPE_INSUFFICIENT"
    conn = ExternalConnection.objects.get(user=user, provider="GOOGLE_DRIVE")
    assert conn.access_token_enc == "" and conn.refresh_token_enc == ""
    assert FakeAdapter.revoked  # the unusable grant is revoked best effort
    assert_error_body_for_token(user)


def assert_error_body_for_token(user: User) -> None:
    from shared.errors import AppError

    with pytest.raises(AppError) as err:
        get_access_token(user.pk, "GOOGLE_DRIVE")
    assert err.value.code == "A10_CONNECTION_REAUTH_REQUIRED" and err.value.http_status == 409


def test_reconnect_after_reauth_required_restores_connected() -> None:
    """A10-R03: connecting again replaces the broken credential."""
    api, user = logged_in()
    connect(api, "google_drive", code="fake-scope:tester")
    assert location(connect(api, "google_drive")).endswith("connected=google_drive")
    conn = ExternalConnection.objects.get(user=user, provider="GOOGLE_DRIVE")
    assert conn.status == "CONNECTED" and conn.error_code is None
    assert get_access_token(user.pk, "GOOGLE_DRIVE").startswith("fake-access:tester")


def test_callback_never_returns_json_or_provider_data() -> None:
    """A10-R01: the callback only redirects (no-store, no referrer) and echoes no code."""
    api, _ = logged_in()
    url = api.start("github").json()["authorization_url"]
    resp = api.follow(url, code="fake-error:A10_OAUTH_EXCHANGE_FAILED")
    assert resp.status_code == 302 and resp.content == b""
    assert resp["Cache-Control"] == "no-store" and resp["Referrer-Policy"] == "no-referrer"
    assert "fake-error" not in resp["Location"]


# --- disconnect -------------------------------------------------------------------------


def test_disconnect_revokes_deletes_and_is_idempotent() -> None:
    """A10-R03: DELETE revokes at the provider, removes the credential, 204 again when absent."""
    api, user = logged_in()
    connect(api, "google_drive")
    assert_error_body(
        api.delete(f"{BASE}/connections/google_drive", csrf=False), "CSRF_FAILED", 403
    )
    resp = api.delete(f"{BASE}/connections/google_drive")
    assert resp.status_code == 204
    assert FakeAdapter.revoked == ["fake-refresh:tester"]
    assert not ExternalConnection.objects.filter(user=user).exists()
    assert api.delete(f"{BASE}/connections/google_drive").status_code == 204
    assert api.delete(f"{BASE}/connections/github").status_code == 204
    assert_error_body(api.delete(f"{BASE}/connections/dropbox"), "NOT_FOUND", 404)
    from shared.errors import AppError

    with pytest.raises(AppError) as err:
        get_access_token(user.pk, "GOOGLE_DRIVE")
    assert err.value.code == "A10_CONNECTION_NOT_CONNECTED"


def test_connections_are_isolated_per_owner() -> None:
    """A10-R02: user B neither sees nor disconnects user A's credential."""
    api_a, user_a = logged_in()
    connect(api_a, "github")
    api_b, user_b = logged_in(make_user("b@example.com", admin=False))
    items = api_b.get(f"{BASE}/connections").json()["items"]
    assert all(i["status"] == "NOT_CONNECTED" for i in items)
    assert api_b.delete(f"{BASE}/connections/github").status_code == 204
    assert ExternalConnection.objects.filter(user=user_a, provider="GITHUB").exists()
    from shared.errors import AppError

    with pytest.raises(AppError):
        get_access_token(user_b.pk, "GITHUB")


# --- Google login: link and sign in ------------------------------------------------------


def link_google(api: Api, user: User, code: str | None = None) -> str:
    return location(connect(api, "google_login", code=code, current_password=PASSWORD))


def test_link_requires_reauthentication() -> None:
    """A10-R01: linking Google login needs current_password (missing 422, wrong 401)."""
    api, _ = logged_in()
    assert_error_body(api.start("google_login"), "VALIDATION_FAILED", 422)
    assert_error_body(
        api.start("google_login", {"current_password": "wrong-password-123"}),
        "A10_INVALID_CREDENTIALS",
        401,
    )
    assert OAuthState.objects.count() == 0


def test_link_then_google_sign_in_rotates_session() -> None:
    """A10-R01: linked Google account signs in (new session key); no account is created."""
    api, user = logged_in()
    assert link_google(api, user) == f"{CONN}?connected=google_login"
    me = assert_matches(api.get(f"{BASE}/me"), "Account.json")
    assert me["google_login_linked"] is True
    link = ExternalConnection.objects.get(user=user, provider="GOOGLE_LOGIN")
    assert link.subject == "fake-google_login-tester" and link.access_token_enc == ""
    assert api.post(f"{BASE}/logout").status_code == 204

    browser = Api()
    start = browser.get(f"{BASE}/oauth/google_login/start")
    assert start.status_code == 302
    pre_key = browser.session_key()
    assert pre_key and Session.objects.filter(session_key=pre_key).exists()
    row = OAuthState.objects.filter(flow="LOGIN").get()
    assert row.user_id is None and len(row.nonce) >= 32 and row.session_key == pre_key
    landed = location(browser.follow(start["Location"]))
    assert landed == "/"
    assert (
        browser.session_key() != pre_key
        and not Session.objects.filter(session_key=pre_key).exists()
    )
    assert browser.get(f"{BASE}/me").json()["id"] == str(user.pk)
    assert User.objects.count() == 1


def test_google_sign_in_return_to_and_already_authenticated() -> None:
    """A10-R01: return_to honoured; a logged-in caller is redirected without contacting Google."""
    api, user = logged_in()
    link_google(api, user)
    api.post(f"{BASE}/logout")
    browser = Api()
    start = browser.get(f"{BASE}/oauth/google_login/start?return_to=/posts%3Fa=1")
    assert location(browser.follow(start["Location"])) == "/posts?a=1"
    before = OAuthState.objects.count()
    again = browser.get(f"{BASE}/oauth/google_login/start?return_to=/dashboard")
    assert location(again) == "/dashboard" and OAuthState.objects.count() == before


def test_google_sign_in_rejects_unlinked_unverified_and_bad_nonce() -> None:
    """A10-R01: unlinked Google account never creates a user; unverified email and nonce checks."""
    api, user = logged_in()
    link_google(api, user)
    api.post(f"{BASE}/logout")
    cases = {
        "fake:stranger": "A10_GOOGLE_ACCOUNT_NOT_LINKED",
        "fake-unverified:tester": "A10_GOOGLE_EMAIL_UNVERIFIED",
        "fake-nonce:tester": "A10_OAUTH_EXCHANGE_FAILED",
        "fake-error:A10_OAUTH_EXCHANGE_FAILED": "A10_OAUTH_EXCHANGE_FAILED",
    }
    for code, error in cases.items():
        browser = Api()
        start = browser.get(f"{BASE}/oauth/google_login/start")
        landed = location(browser.follow(start["Location"], code=code))
        assert landed == f"/login?error={error}"
        assert_error_body(browser.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    browser = Api()
    denied = browser.follow(
        browser.get(f"{BASE}/oauth/google_login/start")["Location"], code="", error="access_denied"
    )
    assert location(denied) == "/login?error=A10_OAUTH_PROVIDER_DENIED"
    assert User.objects.count() == 1


def test_google_sign_in_refused_for_inactive_user() -> None:
    """A10-R01/R02: a deactivated account cannot sign in through Google either."""
    api, user = logged_in()
    link_google(api, user)
    api.post(f"{BASE}/logout")
    User.objects.filter(pk=user.pk).update(is_active=False)
    browser = Api()
    landed = location(browser.follow(browser.get(f"{BASE}/oauth/google_login/start")["Location"]))
    assert landed == "/login?error=A10_GOOGLE_ACCOUNT_NOT_LINKED"


def test_google_sign_in_state_must_belong_to_the_starting_session() -> None:
    """A10-R01: a callback from a different browser than the one that started it fails."""
    api, user = logged_in()
    link_google(api, user)
    api.post(f"{BASE}/logout")
    victim = Api()
    url = victim.get(f"{BASE}/oauth/google_login/start")["Location"]
    attacker = Api()
    assert location(attacker.follow(url)) == "/login?error=A10_OAUTH_STATE_INVALID"
    assert_error_body(attacker.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)


def test_google_login_identity_cannot_link_to_two_accounts() -> None:
    """A10-R01: the same Google subject on a second local account -> A10_IDENTITY_ALREADY_LINKED."""
    api, user = logged_in()
    link_google(api, user)
    other = make_user("other@example.com", admin=False)
    api2, _ = logged_in(other)
    landed = link_google(api2, other)
    assert landed == f"{CONN}?error=A10_IDENTITY_ALREADY_LINKED&provider=google_login"
    assert ExternalConnection.objects.filter(provider="GOOGLE_LOGIN").count() == 1
    unverified = link_google(api2, other, code="fake-unverified:fresh")
    assert unverified.endswith("error=A10_GOOGLE_EMAIL_UNVERIFIED&provider=google_login")
    assert link_google(api2, other, code="fake:fresh") == f"{CONN}?connected=google_login"


def test_email_equality_never_links_accounts() -> None:
    """A10-R01: signing in with a Google account whose email equals ours does not auto-link."""
    api, user = logged_in()
    # no link exists; the fake Google identity (tester@fake.example) matches no row by subject
    api.post(f"{BASE}/logout")
    make_user("tester@fake.example", admin=False)
    browser = Api()
    landed = location(browser.follow(browser.get(f"{BASE}/oauth/google_login/start")["Location"]))
    assert landed == "/login?error=A10_GOOGLE_ACCOUNT_NOT_LINKED"


def test_unlink_google_login_rules() -> None:
    """A10-R01: unlinking works with a password and is refused without one (LAST_LOGIN_METHOD)."""
    api, user = logged_in()
    link_google(api, user)
    user.set_unusable_password()
    user.save()
    api.client.force_login(user)  # the password change invalidated the old session
    assert_error_body(api.delete(f"{BASE}/connections/google_login"), "A10_LAST_LOGIN_METHOD", 409)
    assert ExternalConnection.objects.filter(provider="GOOGLE_LOGIN").exists()
    user.set_password(PASSWORD)
    user.save()
    api2, _ = logged_in(user)
    assert api2.delete(f"{BASE}/connections/google_login").status_code == 204
    assert not ExternalConnection.objects.filter(provider="GOOGLE_LOGIN").exists()


def test_google_start_is_get_only_for_login_and_blocks_cross_site() -> None:
    """A10-R01: cross-site navigation -> 403; other providers have no GET start."""
    browser = Api()
    cross = browser.get(f"{BASE}/oauth/google_login/start", HTTP_SEC_FETCH_SITE="cross-site")
    assert_error_body(cross, "PERMISSION_DENIED", 403)
    assert OAuthState.objects.count() == 0
    for site in ("same-origin", "same-site", "none"):
        assert (
            Api().get(f"{BASE}/oauth/google_login/start", HTTP_SEC_FETCH_SITE=site).status_code
            == 302
        )
    for provider in ("github", "google_drive", "dropbox"):
        assert_error_body(Api().get(f"{BASE}/oauth/{provider}/start"), "NOT_FOUND", 404)
    assert_error_body(
        Api().get(f"{BASE}/oauth/google_login/start?return_to=https://evil.example/"),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(
        Api().get(f"{BASE}/oauth/google_login/start?return_to=//evil.example"),
        "VALIDATION_FAILED",
        422,
    )


def test_google_start_on_other_host_redirects_to_login_error() -> None:
    """A10-R05: localhost instead of 127.0.0.1 -> /login?error=A10_OAUTH_ORIGIN_MISMATCH."""
    browser = Api(host="localhost:18580")
    resp = browser.get(f"{BASE}/oauth/google_login/start")
    assert location(resp) == "/login?error=A10_OAUTH_ORIGIN_MISMATCH"
    assert OAuthState.objects.count() == 0


@override_settings(
    AIBW_EXTERNAL_MODE="real", AIBW_GOOGLE_CLIENT_ID="", AIBW_GOOGLE_CLIENT_SECRET=""
)
def test_google_login_start_not_configured() -> None:
    """A10-R05: Google sign-in without client config -> 503 A10_OAUTH_NOT_CONFIGURED."""
    assert_error_body(
        Api().get(f"{BASE}/oauth/google_login/start"), "A10_OAUTH_NOT_CONFIGURED", 503
    )


def test_no_plaintext_secrets_in_logs(caplog: pytest.LogCaptureFixture) -> None:
    """A10-R03: tokens, state and PKCE verifier never reach the logs."""
    import logging

    for name in ("apps.accounts", "shared", "django.request"):
        logging.getLogger(name).addHandler(caplog.handler)
    caplog.set_level(logging.DEBUG)
    api, user = logged_in()
    started = api.start("google_drive").json()["authorization_url"]
    state = state_of(started)
    verifier = crypto.decrypt(OAuthState.objects.get().code_verifier_enc)
    api.follow(started)
    ExternalConnection.objects.update(expires_at=timezone.now())
    token = get_access_token(user.pk, "GOOGLE_DRIVE")
    api.delete(f"{BASE}/connections/google_drive")
    text = caplog.text
    assert text  # logging is active
    for secret in (state, verifier, token, "fake-refresh:tester", PASSWORD):
        assert secret not in text


def test_a10_r03_google_full_url_scope_names_count_as_granted() -> None:
    """Real Google answers the requested `email` scope with its full userinfo.email URL (the fake
    answers `email`); linking Google sign-in must not end in REAUTH_REQUIRED."""
    from apps.accounts.providers import scopes_satisfied

    real_google = ("openid", "https://www.googleapis.com/auth/userinfo.email")
    assert scopes_satisfied(real_google, "GOOGLE_LOGIN")
    assert scopes_satisfied(("openid", "email"), "GOOGLE_LOGIN")
    assert not scopes_satisfied(("openid",), "GOOGLE_LOGIN")
    assert scopes_satisfied(("https://www.googleapis.com/auth/drive.file",), "GOOGLE_DRIVE")
    assert not scopes_satisfied(("https://www.googleapis.com/auth/drive",), "GOOGLE_DRIVE")
    assert not scopes_satisfied(("repo:status",), "GITHUB")

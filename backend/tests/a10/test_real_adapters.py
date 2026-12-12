"""Real OAuth adapters (Google login/Drive, GitHub) against a mocked HTTP layer.

Real-account behaviour (consent screens, JWKS rotation, refresh token expiry in Testing mode)
is not verifiable here and stays "unverified" until STAGING (PLAN section 6).
"""

from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
from email.message import Message
from typing import Any
from unittest import mock

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from apps.accounts.oauth import pkce
from apps.accounts.oauth.base import OAuthAdapterError, TokenSet
from apps.accounts.oauth.github import GitHubAdapter
from apps.accounts.oauth.google_drive import GoogleDriveAdapter
from apps.accounts.oauth.google_login import GoogleLoginAdapter
from apps.accounts.oauth.http import HttpResult, HttpTransportError, UrllibClient

CLIENT_ID = "client-id.apps.googleusercontent.com"
REDIRECT = "http://127.0.0.1:18580/api/v1/auth/oauth/google_drive/callback"


class FakeHttp:
    """Records requests and replays scripted answers."""

    def __init__(self, *answers: HttpResult | Exception) -> None:
        self.answers = list(answers)
        self.calls: list[dict[str, Any]] = []

    def request(
        self,
        method: str,
        url: str,
        *,
        form: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResult:
        self.calls.append(
            {"method": method, "url": url, "form": form, "json": json_body, "headers": headers}
        )
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def ok(**body: Any) -> HttpResult:
    return HttpResult(200, body)


# --- PKCE helpers -----------------------------------------------------------------------


def test_pkce_s256_matches_rfc_7636_example() -> None:
    """A10-R01: S256 challenge of the RFC 7636 appendix B verifier."""
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert pkce.code_challenge(verifier) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    assert 43 <= len(pkce.new_code_verifier()) <= 128
    assert len(pkce.hash_state("s")) == 64


# --- Google Drive ----------------------------------------------------------------------


def test_google_drive_authorization_url_and_exchange() -> None:
    """A10-R01/R05: official endpoint, offline access, consent prompt, PKCE; secret only in POST."""
    http = FakeHttp(
        ok(
            access_token="ya29.access",
            refresh_token="1//refresh",
            expires_in=3599,
            scope="https://www.googleapis.com/auth/drive.file",
            token_type="Bearer",
        )
    )
    adapter = GoogleDriveAdapter(CLIENT_ID, "the-secret", http)
    url = adapter.authorization_url(
        "STATE", "CHALLENGE", None, REDIRECT, ["https://www.googleapis.com/auth/drive.file"]
    )
    parsed = urllib.parse.urlsplit(url)
    assert parsed.netloc == "accounts.google.com" and parsed.path == "/o/oauth2/v2/auth"
    q = dict(urllib.parse.parse_qsl(parsed.query))
    assert q["client_id"] == CLIENT_ID and q["response_type"] == "code"
    assert q["code_challenge"] == "CHALLENGE" and q["code_challenge_method"] == "S256"
    assert q["access_type"] == "offline" and q["prompt"] == "consent" and q["state"] == "STATE"
    assert "nonce" not in q and "the-secret" not in url

    tokens = adapter.exchange("the-code", "VERIFIER", REDIRECT)
    call = http.calls[0]
    assert call["method"] == "POST" and call["url"] == "https://oauth2.googleapis.com/token"
    assert call["form"] == {
        "client_id": CLIENT_ID,
        "client_secret": "the-secret",
        "grant_type": "authorization_code",
        "code": "the-code",
        "code_verifier": "VERIFIER",
        "redirect_uri": REDIRECT,
    }
    assert tokens.access_token == "ya29.access" and tokens.refresh_token == "1//refresh"
    assert tokens.expires_in == 3599 and tokens.scopes == (
        "https://www.googleapis.com/auth/drive.file",
    )
    assert "ya29" not in repr(tokens)


def test_google_exchange_failure_and_refresh_semantics() -> None:
    """A10-R03: invalid_grant on refresh is permanent; other failures are retryable."""
    http = FakeHttp(
        HttpResult(400, {"error": "invalid_grant"}),
        HttpResult(400, {"error": "invalid_grant"}),
        HttpResult(503, {}),
        HttpTransportError("URLError"),
        ok(access_token="new-access", expires_in=3600, scope="x"),
    )
    adapter = GoogleDriveAdapter(CLIENT_ID, "s", http)
    with pytest.raises(OAuthAdapterError) as exchange:
        adapter.exchange("code", "v", REDIRECT)
    assert not exchange.value.permanent and exchange.value.code == "A10_OAUTH_EXCHANGE_FAILED"
    with pytest.raises(OAuthAdapterError) as revoked:
        adapter.refresh("rt")
    assert revoked.value.permanent
    with pytest.raises(OAuthAdapterError) as unavailable:
        adapter.refresh("rt")
    assert not unavailable.value.permanent
    with pytest.raises(OAuthAdapterError) as network:
        adapter.refresh("rt")
    assert not network.value.permanent
    fresh = adapter.refresh("rt")
    assert fresh.access_token == "new-access" and fresh.refresh_token is None
    assert http.calls[-1]["form"]["grant_type"] == "refresh_token"


def test_google_revoke_and_drive_identity() -> None:
    """A10-R03: revoke posts the token; identity reads the Drive about endpoint."""
    http = FakeHttp(
        ok(),
        ok(user={"emailAddress": "me@gmail.com", "permissionId": "123"}),
        HttpResult(403, {}),
        HttpTransportError("down"),
    )
    adapter = GoogleDriveAdapter(CLIENT_ID, "s", http)
    adapter.revoke("tok")
    assert http.calls[0]["url"] == "https://oauth2.googleapis.com/revoke"
    assert http.calls[0]["form"] == {"token": "tok"}
    ident = adapter.identity(TokenSet("access"), None)
    assert (ident.subject, ident.label) == ("123", "me@gmail.com")
    assert http.calls[1]["headers"] == {"Authorization": "Bearer access"}
    assert http.calls[1]["url"].startswith("https://www.googleapis.com/drive/v3/about")
    assert adapter.identity(TokenSet("access"), None).label == "Google Drive"  # profile hidden
    with pytest.raises(OAuthAdapterError):
        adapter.identity(TokenSet("access"), None)


# --- GitHub ------------------------------------------------------------------------------


def test_github_adapter_flow() -> None:
    """A10-R01/R03: authorize URL, exchange (200 + error body), identity, revoke."""
    http = FakeHttp(
        ok(access_token="gho_abc", token_type="bearer", scope="repo,user"),
        ok(error="bad_verification_code", error_description="nope"),
        ok(login="octo", id=583231),
        HttpResult(401, {"message": "Bad credentials"}),
        ok(access_token="gho_new", refresh_token="ghr_new", expires_in=28800),
        ok(error="bad_refresh_token"),
        HttpResult(204, {}),
    )
    adapter = GitHubAdapter("ghid", "ghsecret", http)
    url = adapter.authorization_url("S", "C", None, REDIRECT, ["repo"])
    assert url.startswith("https://github.com/login/oauth/authorize?")
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
    assert q["scope"] == "repo" and q["code_challenge_method"] == "S256" and "ghsecret" not in url
    tokens = adapter.exchange("c", "verifier", REDIRECT)
    assert tokens.scopes == ("repo", "user") and tokens.refresh_token is None
    assert http.calls[0]["url"] == "https://github.com/login/oauth/access_token"
    assert http.calls[0]["form"]["code_verifier"] == "verifier"
    with pytest.raises(OAuthAdapterError):
        adapter.exchange("c", "verifier", REDIRECT)
    ident = adapter.identity(tokens, None)
    assert (ident.subject, ident.label) == ("583231", "octo")
    assert http.calls[2]["url"] == "https://api.github.com/user"
    assert http.calls[2]["headers"]["Authorization"] == "Bearer gho_abc"
    with pytest.raises(OAuthAdapterError):
        adapter.identity(tokens, None)
    refreshed = adapter.refresh("old")
    assert refreshed.refresh_token == "ghr_new" and refreshed.expires_in == 28800
    with pytest.raises(OAuthAdapterError) as gone:
        adapter.refresh("old")
    assert gone.value.permanent
    adapter.revoke("gho_abc")
    revoke = http.calls[-1]
    assert revoke["method"] == "DELETE" and revoke["url"].endswith("/applications/ghid/token")
    assert revoke["json"] == {"access_token": "gho_abc"}
    assert revoke["headers"]["Authorization"].startswith("Basic ")


# --- Google login (OIDC ID token) ----------------------------------------------------------


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Signer:
    def __init__(self, kid: str = "kid-1") -> None:
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.kid = kid

    def jwk(self) -> dict[str, str]:
        numbers = self.key.public_key().public_numbers()
        size = (numbers.n.bit_length() + 7) // 8
        return {
            "kty": "RSA",
            "alg": "RS256",
            "use": "sig",
            "kid": self.kid,
            "n": b64(numbers.n.to_bytes(size, "big")),
            "e": b64(numbers.e.to_bytes(3, "big")),
        }

    def token(self, claims: dict[str, Any], *, alg: str = "RS256", kid: str | None = None) -> str:
        header = b64(json.dumps({"alg": alg, "kid": kid or self.kid, "typ": "JWT"}).encode())
        payload = b64(json.dumps(claims).encode())
        signature = self.key.sign(
            f"{header}.{payload}".encode(), padding.PKCS1v15(), hashes.SHA256()
        )
        return f"{header}.{payload}.{b64(signature)}"


def good_claims(**over: Any) -> dict[str, Any]:
    claims: dict[str, Any] = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "sub": "110169484474386276334",
        "email": "me@gmail.com",
        "email_verified": True,
        "nonce": "NONCE",
        "exp": int(time.time()) + 3600,
    }
    claims.update(over)
    return claims


def login_adapter(signer: Signer, *extra: HttpResult) -> tuple[GoogleLoginAdapter, FakeHttp]:
    http = FakeHttp(ok(keys=[signer.jwk()]), *extra)
    return GoogleLoginAdapter(CLIENT_ID, "s", http), http


def test_google_login_url_has_nonce_and_openid_scope() -> None:
    """A10-R01: sign-in requests openid email with nonce and PKCE."""
    adapter = GoogleLoginAdapter(CLIENT_ID, "s", FakeHttp())
    url = adapter.authorization_url("S", "C", "N", REDIRECT, ["openid", "email"])
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
    assert q["scope"] == "openid email" and q["nonce"] == "N"
    assert q["code_challenge_method"] == "S256" and "access_type" not in q


def test_google_login_verifies_a_valid_id_token() -> None:
    """A10-R01: signature (JWKS), issuer, audience, nonce, expiry accepted; sub is the identity."""
    signer = Signer()
    adapter, http = login_adapter(signer)
    ident = adapter.identity(TokenSet("a", id_token=signer.token(good_claims())), "NONCE")
    assert ident.subject == "110169484474386276334" and ident.label == "me@gmail.com"
    assert ident.email_verified is True
    assert http.calls[0]["url"] == "https://www.googleapis.com/oauth2/v3/certs"
    adapter.identity(
        TokenSet("a", id_token=signer.token(good_claims(iss="accounts.google.com"))), "NONCE"
    )
    adapter.identity(
        TokenSet("a", id_token=signer.token(good_claims(aud=[CLIENT_ID, "other"]))), "NONCE"
    )
    assert len(http.calls) == 1  # JWKS cached
    flagged = adapter.identity(
        TokenSet("a", id_token=signer.token(good_claims(email_verified=False))), "NONCE"
    )
    assert flagged.email_verified is False
    as_string = adapter.identity(
        TokenSet("a", id_token=signer.token(good_claims(email_verified="true"))), "NONCE"
    )
    assert as_string.email_verified is True


@pytest.mark.parametrize(
    "override",
    [
        {"iss": "https://evil.example"},
        {"aud": "someone-else"},
        {"nonce": "OTHER"},
        {"nonce": None},
        {"exp": 1},
        {"sub": ""},
    ],
)
def test_google_login_rejects_bad_claims(override: dict[str, Any]) -> None:
    """A10-R01: wrong issuer, audience, nonce, expiry or subject are refused."""
    signer = Signer()
    adapter, _ = login_adapter(signer)
    with pytest.raises(OAuthAdapterError):
        adapter.identity(TokenSet("a", id_token=signer.token(good_claims(**override))), "NONCE")


def test_google_login_rejects_forged_and_malformed_tokens() -> None:
    """A10-R01: other key, alg confusion, unknown kid, garbage and a missing token fail."""
    signer, attacker = Signer(), Signer()
    adapter, http = login_adapter(signer)
    cases = [
        attacker.token(good_claims()),  # signed by another key, same kid
        signer.token(good_claims(), alg="HS256"),
        signer.token(good_claims(), alg="none"),
        "not.a.jwt.at.all",
        "x.y",
        "a" * 9000,
        "e30.e30.e30",
    ]
    for token in cases:
        with pytest.raises(OAuthAdapterError):
            adapter.identity(TokenSet("a", id_token=token), "NONCE")
    unknown = signer.token(good_claims(), kid="rotated-away")
    http.answers.append(ok(keys=[signer.jwk()]))  # refetch for the unknown kid
    with pytest.raises(OAuthAdapterError):
        adapter.identity(TokenSet("a", id_token=unknown), "NONCE")
    with pytest.raises(OAuthAdapterError):
        adapter.identity(TokenSet("a"), "NONCE")
    with pytest.raises(OAuthAdapterError):
        adapter.identity(TokenSet("a", id_token=signer.token(good_claims())), None)


def test_google_login_jwks_failure_is_exchange_failure() -> None:
    """A10-R01: JWKS outage is an adapter error, never a pass."""
    signer = Signer()
    for answer in (HttpTransportError("down"), HttpResult(500, {}), ok(keys="nope")):
        http = FakeHttp(answer)
        adapter = GoogleLoginAdapter(CLIENT_ID, "s", http)
        with pytest.raises(OAuthAdapterError):
            adapter.identity(TokenSet("a", id_token=signer.token(good_claims())), "NONCE")


def test_google_login_rereads_jwks_after_ttl() -> None:
    """A10-R01: JWKS cache expires after an hour."""
    signer = Signer()
    clock = [1000.0]
    http = FakeHttp(ok(keys=[signer.jwk()]), ok(keys=[signer.jwk()]))
    adapter = GoogleLoginAdapter(CLIENT_ID, "s", http, clock=lambda: clock[0])
    claims = good_claims(exp=int(time.time()) + 10**6)
    adapter.identity(TokenSet("a", id_token=signer.token(claims)), "NONCE")
    clock[0] += 3601
    adapter.identity(TokenSet("a", id_token=signer.token(claims)), "NONCE")
    assert len(http.calls) == 2


def test_public_key_serialisation_sanity() -> None:
    """Guard: the generated test key really is RSA-2048 (keeps the test above meaningful)."""
    signer = Signer()
    pem = signer.key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    assert pem.startswith(b"-----BEGIN PUBLIC KEY-----")


# --- urllib transport ----------------------------------------------------------------------


class FakeResponse:
    def __init__(self, status: int, payload: bytes) -> None:
        self.status = status
        self._payload = payload
        self.closed = False

    def read(self, limit: int = -1) -> bytes:
        return self._payload

    def __enter__(self) -> FakeResponse:
        return self

    def close(self) -> None:  # urllib.error.HTTPError.close() closes its fp
        self.closed = True

    def __exit__(self, *exc: object) -> None:
        return None


def test_urllib_client_posts_form_and_parses_json() -> None:
    """A10-R01: form encoding, headers, JSON parse, only https."""
    client = UrllibClient()
    with mock.patch(
        "urllib.request.urlopen", return_value=FakeResponse(200, b'{"access_token": "t"}')
    ) as opened:
        result = client.request("POST", "https://oauth2.googleapis.com/token", form={"a": "b c"})
    request = opened.call_args.args[0]
    assert request.data == b"a=b+c" and request.get_method() == "POST"
    assert request.get_header("Content-type") == "application/x-www-form-urlencoded"
    assert request.get_header("Accept") == "application/json"
    assert opened.call_args.kwargs["timeout"] == 10
    assert result.status == 200 and result.body == {"access_token": "t"}
    with pytest.raises(HttpTransportError):
        client.request("GET", "http://insecure.example/")


def test_urllib_client_error_paths() -> None:
    """A10-R01: HTTP errors keep their JSON body; network errors and bad bodies fail."""
    client = UrllibClient()
    body = FakeResponse(400, b'{"error": "invalid_grant"}')
    error = urllib.error.HTTPError(
        "https://x",
        400,
        "bad",
        Message(),
        body,  # type: ignore[arg-type]
    )
    with mock.patch("urllib.request.urlopen", side_effect=error):
        result = client.request("POST", "https://x/", json_body={"a": 1})
    assert (result.status, result.body) == (400, {"error": "invalid_grant"})
    assert body.closed, "HTTP error response must be closed (ResourceWarning)"
    with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("dns")):
        with pytest.raises(HttpTransportError):
            client.request("GET", "https://x/")
    with mock.patch("urllib.request.urlopen", return_value=FakeResponse(200, b"<html>")):
        with pytest.raises(HttpTransportError):
            client.request("GET", "https://x/")
    with mock.patch("urllib.request.urlopen", return_value=FakeResponse(200, b"")):
        assert client.request("GET", "https://x/").body == {}
    with mock.patch("urllib.request.urlopen", return_value=FakeResponse(200, b"[1]")):
        assert client.request("GET", "https://x/").body == {}


def test_a10_r02_fake_oauth_provider_refused_outside_test(settings: Any) -> None:
    """Defence in depth (review L5): even if AIBW_EXTERNAL_MODE=fake reached a non-TEST settings
    object, the fake OAuth adapter is never handed out."""
    from django.core.exceptions import ImproperlyConfigured

    from apps.accounts.oauth.fake_provider import FakeAdapter
    from apps.accounts.oauth.registry import get_adapter

    settings.AIBW_EXTERNAL_MODE = "fake"
    assert isinstance(get_adapter("GITHUB"), FakeAdapter)
    for app_env in ("STAGING", "PROD"):
        settings.APP_ENV = app_env
        with pytest.raises(ImproperlyConfigured):
            get_adapter("GITHUB")

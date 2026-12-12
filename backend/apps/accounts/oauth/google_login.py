"""Google sign-in adapter (OIDC): scope `openid email`, ID token verified locally.

The ID token signature is checked with Google's JWKS using `cryptography` (RS256), then
issuer, audience, expiry and nonce are validated. Identity is the `sub` claim, not the email.
"""

from __future__ import annotations

import base64
import hmac
import json
import time
from collections.abc import Callable
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from apps.accounts.oauth.base import ExternalIdentity, OAuthAdapterError, TokenSet
from apps.accounts.oauth.google_common import GoogleOAuthBase
from apps.accounts.oauth.http import HttpClient, HttpTransportError

JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
ISSUERS = ("https://accounts.google.com", "accounts.google.com")
JWKS_TTL_SECONDS = 3600
CLOCK_SKEW_SECONDS = 60
MAX_ID_TOKEN_CHARS = 8192


def _b64url_decode(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def _decode_json(segment: str) -> dict[str, Any]:
    value = json.loads(_b64url_decode(segment))
    if not isinstance(value, dict):
        raise ValueError("segment is not an object")
    return value


class GoogleLoginAdapter(GoogleOAuthBase):
    def __init__(
        self,
        client_id: str,
        client_secret: str,
        http: HttpClient | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        super().__init__(client_id, client_secret, http)
        self._clock = clock
        self._jwks: tuple[float, dict[str, Any]] | None = None

    def identity(self, tokens: TokenSet, nonce: str | None) -> ExternalIdentity:
        if not tokens.id_token:
            raise OAuthAdapterError(detail="id_token missing")
        claims = self._verify(tokens.id_token, nonce)
        verified = claims.get("email_verified")
        return ExternalIdentity(
            subject=str(claims["sub"]),
            label=str(claims.get("email", "")),
            email_verified=verified is True or verified == "true",
        )

    def _verify(self, id_token: str, nonce: str | None) -> dict[str, Any]:
        try:
            claims = self._verify_unsafe(id_token, nonce)
        except (ValueError, KeyError, TypeError, InvalidSignature) as exc:
            raise OAuthAdapterError(detail="id_token invalid") from exc
        return claims

    def _verify_unsafe(self, id_token: str, nonce: str | None) -> dict[str, Any]:
        if len(id_token) > MAX_ID_TOKEN_CHARS:
            raise ValueError("too long")
        parts = id_token.split(".")
        if len(parts) != 3:
            raise ValueError("not a JWT")
        header = _decode_json(parts[0])
        claims = _decode_json(parts[1])
        signature = _b64url_decode(parts[2])
        if header.get("alg") != "RS256":
            raise ValueError("alg must be RS256")
        key = self._public_key(str(header.get("kid", "")))
        key.verify(
            signature,
            f"{parts[0]}.{parts[1]}".encode("ascii"),
            padding.PKCS1v15(),
            hashes.SHA256(),
        )
        if claims.get("iss") not in ISSUERS:
            raise ValueError("issuer")
        aud = claims.get("aud")
        audiences = aud if isinstance(aud, list) else [aud]
        if self._client_id not in audiences:
            raise ValueError("audience")
        exp = claims.get("exp")
        if not isinstance(exp, int | float) or exp + CLOCK_SKEW_SECONDS < self._clock():
            raise ValueError("expired")
        if not claims.get("sub"):
            raise ValueError("sub")
        token_nonce = claims.get("nonce")
        if not nonce or not isinstance(token_nonce, str):
            raise ValueError("nonce missing")
        if not hmac.compare_digest(token_nonce.encode(), nonce.encode()):
            raise ValueError("nonce mismatch")
        return claims

    def _public_key(self, kid: str) -> rsa.RSAPublicKey:
        for refresh in (False, True):  # retry once with fresh keys if the kid is unknown
            for jwk in self._keys(force=refresh):
                if jwk.get("kid") == kid and jwk.get("kty") == "RSA":
                    numbers = rsa.RSAPublicNumbers(
                        int.from_bytes(_b64url_decode(jwk["e"]), "big"),
                        int.from_bytes(_b64url_decode(jwk["n"]), "big"),
                    )
                    return numbers.public_key()
        raise ValueError("unknown kid")

    def _keys(self, *, force: bool) -> list[dict[str, Any]]:
        now = self._clock()
        if force or self._jwks is None or now - self._jwks[0] > JWKS_TTL_SECONDS:
            try:
                result = self._http.request("GET", JWKS_URL)
            except HttpTransportError as exc:
                raise OAuthAdapterError(detail="jwks unreachable") from exc
            if result.status != 200 or not isinstance(result.body.get("keys"), list):
                raise OAuthAdapterError(detail="jwks unavailable")
            self._jwks = (now, result.body)
        keys = self._jwks[1].get("keys", [])
        return [k for k in keys if isinstance(k, dict)]

"""TEST-only OAuth adapter (MODULE_CONTRACTS 7, PLAN 3). A complete implementation of the
adapter Protocol, not a stub: `authorization_url` returns our own callback URL carrying
`code=fake:<label>` so the real callback code path runs without leaving the process.

Codes understood by `exchange`:
  fake:<label>            success; identity is derived from <label>
  fake-scope:<label>      success but the grant has no scopes (A10_OAUTH_SCOPE_INSUFFICIENT)
  fake-unverified:<label> Google email_verified=false
  fake-nonce:<label>      ID token whose nonce does not match
  fake-error:<code>       exchange fails with that A10 code (anything else: EXCHANGE_FAILED)
Label suffixes: `-short` gives a 30 second access token (forces refresh), `-refresh-invalid`
makes refresh fail permanently (invalid_grant), `-refresh-down` makes it fail transiently.
"""

from __future__ import annotations

import itertools
import re
import urllib.parse
from collections.abc import Sequence

from apps.accounts.oauth.base import ExternalIdentity, OAuthAdapterError, TokenSet
from apps.accounts.providers import SCOPES

DEFAULT_LABEL = "tester"
_LABEL = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_counter = itertools.count(1)


def _expires_in(provider: str, label: str) -> int | None:
    if provider == "GITHUB":
        return None  # OAuth App tokens do not expire
    return 30 if label.endswith("-short") else 3600


class FakeAdapter:
    # Tokens passed to revoke(), so tests can assert best-effort revocation happened.
    revoked: list[str] = []

    def __init__(self, provider: str) -> None:
        self._provider = provider

    def authorization_url(
        self,
        state: str,
        code_challenge: str,
        nonce: str | None,
        redirect_uri: str,
        scopes: Sequence[str],
    ) -> str:
        query = urllib.parse.urlencode({"state": state, "code": f"fake:{DEFAULT_LABEL}"})
        return f"{redirect_uri}?{query}"

    def exchange(self, code: str, code_verifier: str, redirect_uri: str) -> TokenSet:
        if len(code_verifier) < 43:
            raise OAuthAdapterError(detail="PKCE verifier missing")
        kind, _, rest = code.partition(":")
        if kind == "fake-error":
            known = rest if re.fullmatch(r"A10_[A-Z0-9_]+", rest) else "A10_OAUTH_EXCHANGE_FAILED"
            raise OAuthAdapterError(known)
        if kind not in ("fake", "fake-scope", "fake-unverified", "fake-nonce") or not _LABEL.match(
            rest
        ):
            raise OAuthAdapterError(detail="unknown fake code")
        scopes = () if kind == "fake-scope" else SCOPES[self._provider]
        id_token = None
        if self._provider == "GOOGLE_LOGIN":
            flag = {"fake": "ok", "fake-unverified": "unverified", "fake-nonce": "badnonce"}.get(
                kind, "ok"
            )
            id_token = f"fake-id:{rest}:{flag}"
        has_refresh = self._provider == "GOOGLE_DRIVE"
        return TokenSet(
            access_token=f"fake-access:{rest}:{next(_counter)}",
            refresh_token=f"fake-refresh:{rest}" if has_refresh else None,
            expires_in=_expires_in(self._provider, rest),
            scopes=scopes,
            id_token=id_token,
        )

    def refresh(self, refresh_token: str) -> TokenSet:
        kind, _, label = refresh_token.partition(":")
        if kind != "fake-refresh" or not _LABEL.match(label):
            raise OAuthAdapterError(permanent=True, detail="invalid_grant")
        if label.endswith("-refresh-invalid"):
            raise OAuthAdapterError(permanent=True, detail="invalid_grant")
        if label.endswith("-refresh-down"):
            raise OAuthAdapterError(detail="provider unavailable")
        return TokenSet(
            access_token=f"fake-access:{label}:r{next(_counter)}",
            refresh_token=None,
            expires_in=3600,
            scopes=SCOPES[self._provider],
        )

    def revoke(self, token: str) -> None:
        FakeAdapter.revoked.append(token)

    def identity(self, tokens: TokenSet, nonce: str | None) -> ExternalIdentity:
        verified = True
        if tokens.id_token:
            parts = tokens.id_token.split(":")
            if len(parts) != 3 or parts[0] != "fake-id" or not _LABEL.match(parts[1]):
                raise OAuthAdapterError(detail="id_token invalid")
            label, flag = parts[1], parts[2]
            if flag == "badnonce" or not nonce:
                raise OAuthAdapterError(detail="nonce mismatch")
            verified = flag != "unverified"
        else:
            access = tokens.access_token.split(":")
            if len(access) != 3 or access[0] != "fake-access":
                raise OAuthAdapterError(detail="access token invalid")
            label = access[1]
        shown = label if self._provider == "GITHUB" else f"{label}@fake.example"
        return ExternalIdentity(f"fake-{self._provider.lower()}-{label}", shown, verified)

"""GitHub OAuth App adapter (scope `repo`, PKCE S256 sent as well)."""

from __future__ import annotations

import base64
import urllib.parse
from collections.abc import Sequence
from typing import Any

from apps.accounts.oauth.base import ExternalIdentity, OAuthAdapterError, TokenSet
from apps.accounts.oauth.http import HttpClient, HttpTransportError, UrllibClient

AUTH_ENDPOINT = "https://github.com/login/oauth/authorize"
TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token"
USER_URL = "https://api.github.com/user"
API_VERSION = "2022-11-28"


class GitHubAdapter:
    def __init__(self, client_id: str, client_secret: str, http: HttpClient | None = None) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._http: HttpClient = http or UrllibClient()

    def authorization_url(
        self,
        state: str,
        code_challenge: str,
        nonce: str | None,
        redirect_uri: str,
        scopes: Sequence[str],
    ) -> str:
        params = {
            "client_id": self._client_id,
            "redirect_uri": redirect_uri,
            "scope": " ".join(scopes),
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
        return f"{AUTH_ENDPOINT}?{urllib.parse.urlencode(params)}"

    def exchange(self, code: str, code_verifier: str, redirect_uri: str) -> TokenSet:
        return self._token_request(
            {"code": code, "code_verifier": code_verifier, "redirect_uri": redirect_uri}
        )

    def refresh(self, refresh_token: str) -> TokenSet:
        return self._token_request(
            {"grant_type": "refresh_token", "refresh_token": refresh_token}, refreshing=True
        )

    def revoke(self, token: str) -> None:
        basic = base64.b64encode(f"{self._client_id}:{self._client_secret}".encode()).decode()
        try:
            self._http.request(
                "DELETE",
                f"https://api.github.com/applications/{self._client_id}/token",
                json_body={"access_token": token},
                headers={
                    "Authorization": f"Basic {basic}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": API_VERSION,
                },
            )
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="revoke failed") from exc

    def identity(self, tokens: TokenSet, nonce: str | None) -> ExternalIdentity:
        try:
            result = self._http.request(
                "GET",
                USER_URL,
                headers={
                    "Authorization": f"Bearer {tokens.access_token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": API_VERSION,
                },
            )
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="user endpoint unreachable") from exc
        login, ident = result.body.get("login"), result.body.get("id")
        if result.status != 200 or not isinstance(login, str) or ident is None:
            raise OAuthAdapterError(detail=f"user endpoint status {result.status}")
        return ExternalIdentity(subject=str(ident), label=login)

    def _token_request(self, fields: dict[str, str], *, refreshing: bool = False) -> TokenSet:
        form = {"client_id": self._client_id, "client_secret": self._client_secret, **fields}
        try:
            result = self._http.request("POST", TOKEN_ENDPOINT, form=form)
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="token endpoint unreachable") from exc
        body = result.body
        # GitHub answers 200 with {"error": ...} for most failures.
        if result.status != 200 or "error" in body or not isinstance(body.get("access_token"), str):
            permanent = refreshing and body.get("error") in ("bad_refresh_token", "invalid_grant")
            raise OAuthAdapterError(
                permanent=permanent, detail=f"token endpoint status {result.status}"
            )
        return _token_set(body)


def _token_set(body: dict[str, Any]) -> TokenSet:
    scope = body.get("scope")
    expires = body.get("expires_in")
    refresh = body.get("refresh_token")
    return TokenSet(
        access_token=str(body["access_token"]),
        refresh_token=refresh if isinstance(refresh, str) and refresh else None,
        expires_in=int(expires) if isinstance(expires, int | float) else None,
        scopes=tuple(s for s in scope.replace(",", " ").split() if s)
        if isinstance(scope, str)
        else (),
    )

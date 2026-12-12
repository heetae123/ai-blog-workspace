"""Google OAuth 2.0 endpoints shared by the login and Drive adapters."""

from __future__ import annotations

import urllib.parse
from collections.abc import Sequence
from typing import Any

from apps.accounts.oauth.base import OAuthAdapterError, TokenSet
from apps.accounts.oauth.http import HttpClient, HttpTransportError, UrllibClient

AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke"


class GoogleOAuthBase:
    # Extra authorization parameters (Drive adds offline access and consent).
    extra_auth_params: dict[str, str] = {}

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
            "response_type": "code",
            "scope": " ".join(scopes),
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
            **self.extra_auth_params,
        }
        if nonce:
            params["nonce"] = nonce
        return f"{AUTH_ENDPOINT}?{urllib.parse.urlencode(params)}"

    def exchange(self, code: str, code_verifier: str, redirect_uri: str) -> TokenSet:
        body = self._token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "code_verifier": code_verifier,
                "redirect_uri": redirect_uri,
            }
        )
        return _token_set(body)

    def refresh(self, refresh_token: str) -> TokenSet:
        body = self._token_request(
            {"grant_type": "refresh_token", "refresh_token": refresh_token}, refreshing=True
        )
        return _token_set(body)  # Google keeps the refresh token; none is returned

    def revoke(self, token: str) -> None:
        try:
            self._http.request("POST", REVOKE_ENDPOINT, form={"token": token})
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="revoke failed") from exc

    def _token_request(self, fields: dict[str, str], *, refreshing: bool = False) -> dict[str, Any]:
        form = {"client_id": self._client_id, "client_secret": self._client_secret, **fields}
        try:
            result = self._http.request("POST", TOKEN_ENDPOINT, form=form)
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="token endpoint unreachable") from exc
        if result.status != 200 or not isinstance(result.body.get("access_token"), str):
            error = result.body.get("error")
            permanent = refreshing and error == "invalid_grant"
            raise OAuthAdapterError(
                permanent=permanent, detail=f"token endpoint status {result.status}"
            )
        return result.body


def _token_set(body: dict[str, Any]) -> TokenSet:
    expires = body.get("expires_in")
    refresh = body.get("refresh_token")
    scope = body.get("scope")
    id_token = body.get("id_token")
    return TokenSet(
        access_token=str(body["access_token"]),
        refresh_token=refresh if isinstance(refresh, str) and refresh else None,
        expires_in=int(expires) if isinstance(expires, int | float) else None,
        scopes=tuple(scope.split()) if isinstance(scope, str) else (),
        id_token=id_token if isinstance(id_token, str) else None,
    )

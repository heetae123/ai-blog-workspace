"""Adapter Protocol and value types shared by real and fake OAuth adapters (12.2)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True)
class TokenSet:
    access_token: str
    refresh_token: str | None = None
    expires_in: int | None = None
    scopes: tuple[str, ...] = ()
    id_token: str | None = None

    def __repr__(self) -> str:  # never print tokens
        return f"TokenSet(scopes={list(self.scopes)}, expires_in={self.expires_in})"


@dataclass(frozen=True)
class ExternalIdentity:
    subject: str
    label: str
    email_verified: bool = True


class OAuthAdapterError(Exception):
    """Adapter failure. `code` is an A10 code; `permanent` marks invalid_grant style rejections."""

    def __init__(
        self,
        code: str = "A10_OAUTH_EXCHANGE_FAILED",
        *,
        permanent: bool = False,
        detail: str = "",
    ) -> None:
        super().__init__(code)
        self.code = code
        self.permanent = permanent
        self.detail = detail  # safe summary only; never provider bodies or tokens


@dataclass(frozen=True)
class AdapterConfig:
    client_id: str
    client_secret: str
    scopes: Sequence[str] = field(default_factory=tuple)


class OAuthAdapter(Protocol):
    def authorization_url(
        self,
        state: str,
        code_challenge: str,
        nonce: str | None,
        redirect_uri: str,
        scopes: Sequence[str],
    ) -> str: ...

    def exchange(self, code: str, code_verifier: str, redirect_uri: str) -> TokenSet: ...

    def refresh(self, refresh_token: str) -> TokenSet: ...

    def revoke(self, token: str) -> None: ...

    def identity(self, tokens: TokenSet, nonce: str | None) -> ExternalIdentity: ...

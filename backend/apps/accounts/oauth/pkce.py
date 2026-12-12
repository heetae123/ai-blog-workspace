"""PKCE S256 and random value helpers (RFC 7636)."""

from __future__ import annotations

import base64
import hashlib
import secrets


def new_state() -> str:
    return secrets.token_urlsafe(32)  # 32 random bytes


def new_code_verifier() -> str:
    return secrets.token_urlsafe(64)  # 86 chars, within RFC 7636's 43..128


def new_nonce() -> str:
    return secrets.token_urlsafe(32)


def code_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def hash_state(state: str) -> str:
    return hashlib.sha256(state.encode("utf-8")).hexdigest()

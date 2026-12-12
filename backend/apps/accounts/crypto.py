"""Token encryption (MODULE_CONTRACTS 12.4): Fernet via MultiFernet; the first key is current.

Plaintext tokens never go to the DB, logs or responses.
"""

from __future__ import annotations

from collections.abc import Sequence

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings


class TokenDecryptError(Exception):
    """The ciphertext cannot be decrypted with any configured key."""


def _build(keys: Sequence[str]) -> MultiFernet:
    return MultiFernet([Fernet(key.encode("ascii")) for key in keys])


def _fernet() -> MultiFernet:
    # Building is cheap (no KDF); reading settings each time keeps override_settings honest.
    return _build(list(settings.AIBW_TOKEN_ENC_KEYS))


def encrypt(plaintext: str) -> str:
    return _fernet().encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt(ciphertext: str) -> str:
    try:
        return _fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeError) as exc:
        raise TokenDecryptError("token cannot be decrypted") from exc


def rotate(ciphertext: str) -> str:
    """Re-encrypt with the current (first) key. Raises TokenDecryptError for unknown keys."""
    try:
        return _fernet().rotate(ciphertext.encode("ascii")).decode("ascii")
    except (InvalidToken, ValueError, UnicodeError) as exc:
        raise TokenDecryptError("token cannot be rotated") from exc

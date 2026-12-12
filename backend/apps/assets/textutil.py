"""Pure helpers: search normalisation, cursors, file names (MODULE_CONTRACTS 13.6, 15.2)."""

from __future__ import annotations

import base64
import json
import re
import unicodedata
from collections.abc import Mapping
from typing import Any
from urllib.parse import quote

from apps.assets import errors

_WS = re.compile(r"\s+")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
MAX_TERMS = 5


def norm(text: str) -> str:
    """NFKC, lower case, whitespace runs to one space, trimmed (same rule as A03 13.6)."""
    return _WS.sub(" ", unicodedata.normalize("NFKC", text).lower()).strip()


def terms(query: str) -> list[str]:
    normalised = norm(query)
    return normalised.split(" ")[:MAX_TERMS] if normalised else []


def check_query(raw: str | None) -> str | None:
    """``q``: trimmed, 1~100 characters (422 otherwise); None when absent."""
    if raw is None:
        return None
    text = raw.strip()
    if not 1 <= len(text) <= 100:
        raise errors.invalid("q", "검색어는 1~100자여야 합니다.")
    return text


def encode_cursor(payload: Mapping[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str, fingerprint: str) -> list[Any]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        data = json.loads(raw)
        key = data["k"]
        matches = data["h"] == fingerprint
    except (ValueError, KeyError, TypeError, UnicodeDecodeError) as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
    if not matches:
        raise errors.invalid("cursor", "이 cursor는 다른 조건의 목록에서 만든 것입니다.")
    if not isinstance(key, list) or len(key) != 2:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.")
    return key


def clean_file_name(raw: str) -> str:
    """Path parts dropped, NFC, control characters and separators removed, trimmed, 200 chars."""
    name = raw.replace("\\", "/").rsplit("/", 1)[-1]
    name = unicodedata.normalize("NFC", name)
    name = _CONTROL.sub("", name).replace("/", "").replace("\\", "")
    name = name.strip(" \t.")
    return name[:2000].strip(" \t.")  # cut to 200 characters in final_file_name, after the split


def split_extension(name: str) -> tuple[str, str]:
    stem, dot, ext = name.rpartition(".")
    if not dot or not stem:
        return name, ""
    return stem, "." + ext.lower()


def final_file_name(stem: str, extension: str) -> str:
    stem = stem.strip(" \t.")[: 200 - len(extension)].strip(" \t.") or "file"
    return stem + extension


def ascii_fallback(file_name: str) -> str:
    out = []
    for char in file_name:
        if char in '"\\' or ord(char) < 32 or ord(char) == 127 or ord(char) > 126:
            out.append("_")
        else:
            out.append(char)
    return "".join(out)


def content_disposition(disposition: str, file_name: str) -> str:
    return (
        f'{disposition}; filename="{ascii_fallback(file_name)}"; '
        f"filename*=UTF-8''{quote(file_name, safe='')}"
    )


def publish_name(sha256: str, file_name: str, extension: str) -> str:
    stem = (
        file_name[: -len(extension)] if extension and file_name.endswith(extension) else file_name
    )
    ascii_stem = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode("ascii")
    ascii_stem = re.sub(r"[\s_]+", "-", ascii_stem)
    ascii_stem = re.sub(r"[^A-Za-z0-9-]", "", ascii_stem).lower()[:40].strip("-") or "file"
    return f"{sha256[:16]}-{ascii_stem}{extension}"

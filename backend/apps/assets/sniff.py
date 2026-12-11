"""File type decision from the leading bytes and the extension (MODULE_CONTRACTS 15.2).

Standard library only: signature checks for the allowlist and header parsing for image sizes.
The request ``Content-Type`` is never consulted. Nothing is decoded or re-encoded.
"""

from __future__ import annotations

import codecs
import os
import struct
from dataclasses import dataclass
from typing import BinaryIO

OOXML = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
TEXT = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
}
# extension -> (mime, kind, canonical extension, signature family)
ALLOWED: dict[str, tuple[str, str, str, str]] = {
    ".png": ("image/png", "IMAGE", ".png", "png"),
    ".jpg": ("image/jpeg", "IMAGE", ".jpg", "jpeg"),
    ".jpeg": ("image/jpeg", "IMAGE", ".jpg", "jpeg"),
    ".gif": ("image/gif", "IMAGE", ".gif", "gif"),
    ".webp": ("image/webp", "IMAGE", ".webp", "webp"),
    ".pdf": ("application/pdf", "FILE", ".pdf", "pdf"),
    ".zip": ("application/zip", "FILE", ".zip", "zip"),
    **{ext: (mime, "FILE", ext, "zip") for ext, mime in OOXML.items()},
    **{ext: (mime, "FILE", ext, "text") for ext, mime in TEXT.items()},
}
TEXT_MIMES = frozenset(TEXT.values())
HEAD_BYTES = 64


@dataclass(frozen=True)
class Detected:
    mime: str
    kind: str
    extension: str  # canonical
    width: int | None = None
    height: int | None = None


class NotAllowed(Exception):  # noqa: N818
    def __init__(self, detected: str, extension: str) -> None:
        super().__init__(detected)
        self.detected = detected
        self.extension = extension


def family_of(head: bytes) -> str | None:
    """Signature family of the leading bytes (None = no known binary signature)."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head.startswith(b"%PDF-"):
        return "pdf"
    if head.startswith((b"PK\x03\x04", b"PK\x05\x06")):
        return "zip"
    return None


_OTHER_BINARY = (b"MZ", b"\x7fELF", b"\xca\xfe\xba\xbe", b"\xcf\xfa\xed\xfe", b"\x1f\x8b", b"7z")


def describe(head: bytes) -> str:
    """Best-effort name of what the bytes look like, for ``details.detected``."""
    fam = family_of(head)
    if fam is not None:
        return {
            "png": "image/png",
            "jpeg": "image/jpeg",
            "gif": "image/gif",
            "webp": "image/webp",
            "pdf": "application/pdf",
            "zip": "application/zip",
        }[fam]
    if head.startswith(_OTHER_BINARY):
        return "application/octet-stream"
    lowered = head.lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    if lowered.startswith(b"<svg") or (lowered.startswith(b"<?xml") and b"<svg" in lowered):
        return "image/svg+xml"
    if lowered.startswith((b"<!doctype html", b"<html")):
        return "text/html"
    if lowered.startswith(b"<?xml"):
        return "application/xml"
    return "unknown"


def is_utf8_text(stream: BinaryIO) -> bool:
    """Whole stream valid UTF-8 without NUL bytes."""
    decoder = codecs.getincrementaldecoder("utf-8")()
    stream.seek(0)
    while True:
        chunk = stream.read(1024 * 1024)
        if not chunk:
            break
        if b"\x00" in chunk:
            return False
        try:
            decoder.decode(chunk)
        except UnicodeDecodeError:
            return False
    try:
        decoder.decode(b"", final=True)
    except UnicodeDecodeError:
        return False
    return True


def sniff(path: str | os.PathLike[str], extension: str) -> Detected:
    """Decide the type of the file at ``path`` whose (sanitised) extension is ``extension``."""
    ext = extension.lower()
    with open(path, "rb") as stream:
        head = stream.read(HEAD_BYTES)
        row = ALLOWED.get(ext)
        if row is None:
            raise NotAllowed(describe(head), ext)
        mime, kind, canonical, family = row
        if family == "text":
            if family_of(head) is not None or head.startswith(_OTHER_BINARY):
                raise NotAllowed(describe(head), ext)
            if not is_utf8_text(stream):
                raise NotAllowed(describe(head), ext)
            return Detected(mime, kind, canonical)
        if family_of(head) != family:
            raise NotAllowed(describe(head), ext)
        if kind != "IMAGE":
            return Detected(mime, kind, canonical)
        stream.seek(0)
        size = _image_size(stream, family)
        if size is None:
            raise NotAllowed(describe(head), ext)
        return Detected(mime, kind, canonical, size[0], size[1])


# --- image headers -----------------------------------------------------------------------------


def _image_size(stream: BinaryIO, family: str) -> tuple[int, int] | None:
    try:
        parsed = {"png": _png, "gif": _gif, "webp": _webp, "jpeg": _jpeg}[family](stream)
    except (struct.error, ValueError, OSError):
        return None
    if parsed is None or parsed[0] < 1 or parsed[1] < 1:
        return None
    return parsed


def _png(stream: BinaryIO) -> tuple[int, int] | None:
    data = stream.read(33)
    if len(data) < 24 or data[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", data[16:24])
    return width, height


def _gif(stream: BinaryIO) -> tuple[int, int] | None:
    data = stream.read(10)
    if len(data) < 10:
        return None
    width, height = struct.unpack("<HH", data[6:10])
    return width, height


def _webp(stream: BinaryIO) -> tuple[int, int] | None:
    data = stream.read(40)
    chunk = data[12:16]
    if chunk == b"VP8 ":
        if len(data) < 30 or data[23:26] != b"\x9d\x01\x2a":
            return None
        width, height = struct.unpack("<HH", data[26:30])
        return width & 0x3FFF, height & 0x3FFF
    if chunk == b"VP8L":
        if len(data) < 25 or data[20] != 0x2F:
            return None
        bits = int.from_bytes(data[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8X" and len(data) >= 30:
        width = int.from_bytes(data[24:27], "little") + 1
        height = int.from_bytes(data[27:30], "little") + 1
        return width, height
    return None


_NO_LENGTH = frozenset({0x01, *range(0xD0, 0xDA)})
_SOF = frozenset(set(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC})


def _jpeg(stream: BinaryIO) -> tuple[int, int] | None:
    stream.seek(2)
    for _ in range(4096):  # segment budget: a header is never this long
        byte = stream.read(1)
        if not byte:
            return None
        if byte != b"\xff":
            continue
        marker = stream.read(1)
        while marker == b"\xff":
            marker = stream.read(1)
        if not marker:
            return None
        code = marker[0]
        if code == 0x00 or code in _NO_LENGTH:
            continue
        if code in (0xD9, 0xDA):  # EOI / start of scan before any SOF
            return None
        raw = stream.read(2)
        if len(raw) < 2:
            return None
        length = struct.unpack(">H", raw)[0]
        if length < 2:
            return None
        if code in _SOF:
            body = stream.read(5)
            if len(body) < 5:
                return None
            height, width = struct.unpack(">HH", body[1:5])
            return width, height
        stream.seek(length - 2, os.SEEK_CUR)
    return None

"""A06 test helpers: minimal valid files of every allowlisted type and the upload driver."""

from __future__ import annotations

import io
import struct
import uuid
import zipfile
import zlib
from typing import Any

from django.core.files.uploadedfile import SimpleUploadedFile

from apps.assets.models import Asset
from tests.a03.helpers import Api, body_of, document
from tests.a05.helpers import run_jobs
from tests.helpers import assert_matches

API = "/api/v1"


# --- file builders (smallest bytes the type check accepts) -------------------------------------


def _chunk(kind: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(kind + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


def png(width: int = 2, height: int = 3, *, seed: int = 0) -> bytes:
    """A real, decodable PNG for small sizes; header-only (IHDR + IEND) for huge ones."""
    header = b"\x89PNG\r\n\x1a\n" + _chunk(
        b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    )
    if width * height > 10_000:
        return header + _chunk(b"tEXt", b"seed\x00" + str(seed).encode()) + _chunk(b"IEND", b"")
    raw = b"".join(b"\x00" + bytes([(seed + y) % 256]) * (width * 3) for y in range(height))
    return header + _chunk(b"IDAT", zlib.compress(raw)) + _chunk(b"IEND", b"")


def jpeg(width: int = 4, height: int = 5, *, seed: int = 0) -> bytes:
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    comment = b"\xff\xfe" + struct.pack(">H", 2 + 1) + bytes([seed % 256])
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 11, 8, height, width, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + app0 + comment + sof + b"\xff\xd9"


def gif(width: int = 6, height: int = 7, *, seed: int = 0) -> bytes:
    return b"GIF89a" + struct.pack("<HH", width, height) + bytes([0, seed % 256, 0]) + b";"


def webp_lossy(width: int = 8, height: int = 9) -> bytes:
    payload = b"\x00\x00\x00" + b"\x9d\x01\x2a" + struct.pack("<HH", width, height) + b"\x00" * 4
    body = b"WEBP" + b"VP8 " + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", len(body)) + body


def webp_lossless(width: int = 10, height: int = 11) -> bytes:
    bits = (width - 1) | ((height - 1) << 14)
    payload = b"\x2f" + struct.pack("<I", bits) + b"\x00" * 4
    body = b"WEBP" + b"VP8L" + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", len(body)) + body


def webp_extended(width: int = 12, height: int = 13) -> bytes:
    payload = (
        b"\x00\x00\x00\x00" + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    )
    body = b"WEBP" + b"VP8X" + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", len(body)) + body


def pdf(seed: int = 0) -> bytes:
    return b"%PDF-1.4\n% seed " + str(seed).encode() + b"\n%%EOF\n"


def zip_bytes(seed: int = 0) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("a.txt", f"hello {seed}")
    return buf.getvalue()


def text(content: str = "안녕하세요\n") -> bytes:
    return content.encode("utf-8")


# --- driver ----------------------------------------------------------------------------------


def upload(
    api: Api,
    name: str,
    content: bytes,
    *,
    title: str | None = None,
    csrf: str | bool = True,
    field: str = "file",
    content_type: str = "application/octet-stream",
    extra_files: dict[str, tuple[str, bytes]] | None = None,
) -> Any:
    data: dict[str, Any] = {field: SimpleUploadedFile(name, content, content_type=content_type)}
    for extra_field, (extra_name, extra_content) in (extra_files or {}).items():
        data[extra_field] = SimpleUploadedFile(extra_name, extra_content)
    if title is not None:
        data["title"] = title
    headers: dict[str, Any] = {}
    if csrf is not False:
        headers["HTTP_X_CSRFTOKEN"] = api.csrf() if csrf is True else csrf
    return api.client.post(f"{API}/assets", data=data, **headers)


def put_asset(
    api: Api, name: str = "a.png", content: bytes | None = None, **kw: Any
) -> dict[str, Any]:
    """Upload and return the asset body (200 or 202), validated against the Asset schema."""
    resp = upload(api, name, content if content is not None else png(), **kw)
    assert resp.status_code in (200, 202), resp.content
    body: dict[str, Any] = assert_matches(resp, "Asset.json", resp.status_code)
    return body


def with_asset_nodes(*asset_ids: str, kind: str = "image") -> dict[str, Any]:
    nodes = [
        {"type": "image", "attrs": {"asset_id": a, "src": None, "alt": "그림", "title": None}}
        if kind == "image"
        else {"type": "attachment", "attrs": {"asset_id": a, "name": "첨부"}}
        for a in asset_ids
    ]
    return document(
        {"type": "paragraph", "content": [{"type": "text", "text": "본문"}]},
        *nodes,
        asset_ids=tuple(asset_ids),
    )


def get_asset(api: Api, asset_id: str) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(api.get(f"{API}/assets/{asset_id}"), "Asset.json")
    return body


def usage_of(api: Api, asset_id: str) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(
        api.get(f"{API}/assets/{asset_id}/usage"), "AssetUsage.json"
    )
    return body


def upload_and_run(api: Api, name: str = "a.png", content: bytes | None = None) -> dict[str, Any]:
    asset = put_asset(api, name, content)
    run_jobs()
    return get_asset(api, asset["id"])


def asset_row(asset_id: str) -> Asset:
    return Asset.objects.get(pk=asset_id)


def error_of(resp: Any) -> dict[str, Any]:
    body: dict[str, Any] = body_of(resp)
    return body


def new_key() -> str:
    return str(uuid.uuid4())

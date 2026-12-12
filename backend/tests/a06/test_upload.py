"""A06-R04 (file security) and the upload contract of 15.2: type decision, limits, dedupe."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import pytest

from apps.assets import sniff
from apps.assets.models import Asset
from tests.a03.helpers import Api
from tests.a06.helpers import (
    API,
    gif,
    jpeg,
    pdf,
    png,
    put_asset,
    text,
    upload,
    webp_extended,
    webp_lossless,
    webp_lossy,
    zip_bytes,
)
from tests.helpers import assert_error_body, assert_matches

OOXML = {
    "r.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "r.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "r.pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def part_files(tmp_path: Path) -> list[Path]:
    return (
        list((tmp_path / "assets" / "tmp").glob("*"))
        if (tmp_path / "assets" / "tmp").exists()
        else []
    )


@pytest.mark.parametrize(
    ("name", "content", "mime", "kind", "size_px"),
    [
        ("p.png", png(2, 3), "image/png", "IMAGE", (2, 3)),
        ("p.jpg", jpeg(4, 5), "image/jpeg", "IMAGE", (4, 5)),
        ("p.jpeg", jpeg(40, 50), "image/jpeg", "IMAGE", (40, 50)),
        ("p.gif", gif(6, 7), "image/gif", "IMAGE", (6, 7)),
        ("p.webp", webp_lossy(8, 9), "image/webp", "IMAGE", (8, 9)),
        ("q.webp", webp_lossless(10, 11), "image/webp", "IMAGE", (10, 11)),
        ("r.webp", webp_extended(12, 13), "image/webp", "IMAGE", (12, 13)),
        ("d.pdf", pdf(), "application/pdf", "FILE", None),
        ("z.zip", zip_bytes(), "application/zip", "FILE", None),
        *[(n, zip_bytes(), m, "FILE", None) for n, m in OOXML.items()],
        ("n.txt", text(), "text/plain", "FILE", None),
        ("n.md", text("# 제목\n"), "text/markdown", "FILE", None),
        ("n.csv", text("a,b\n1,2\n"), "text/csv", "FILE", None),
        ("n.json", text('{"a": 1}'), "application/json", "FILE", None),
    ],
)
def test_a06_r04_every_allowlisted_type_is_accepted(
    api: Api, name: str, content: bytes, mime: str, kind: str, size_px: tuple[int, int] | None
) -> None:
    """15.2: each allowlisted type is decided from bytes + extension; images get their size."""
    resp = upload(api, name, content, content_type="text/html")  # the client type is ignored
    body = assert_matches(resp, "Asset.json", 202)
    assert (body["mime"], body["kind"], body["state"]) == (mime, kind, "PENDING")
    assert body["inline"] is (kind == "IMAGE")
    assert (body["width"], body["height"]) == (size_px or (None, None))
    assert body["hash"] == hashlib.sha256(content).hexdigest()
    assert body["size"] == len(content)
    assert body["usage_count"] == 0 and body["reference_count"] == 0


@pytest.mark.parametrize(
    ("name", "content", "detected"),
    [
        ("fake.jpg", png(), "image/png"),  # extension disguises a PNG
        ("fake.png", jpeg(), "image/jpeg"),
        ("fake.gif", webp_lossy(), "image/webp"),
        ("fake.pdf", zip_bytes(), "application/zip"),
        ("fake.zip", pdf(), "application/pdf"),
        ("fake.docx", pdf(), "application/pdf"),
        ("fake.png", b"just text, not a png", "unknown"),
        (
            "pic.svg",
            b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            "image/svg+xml",
        ),
        (
            "pic.png",
            b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
            "image/svg+xml",
        ),
        ("page.html", b"<!DOCTYPE html><html><script>alert(1)</script></html>", "text/html"),
        ("page.txt", b"\x89PNG\r\n\x1a\n" + b"\x00" * 20, "image/png"),  # binary head, text ext
        ("run.exe", b"MZ\x90\x00" + b"\x00" * 60, "application/octet-stream"),
        ("run.js", b"alert(1)", "unknown"),
        ("noext", text("hello"), "unknown"),
        ("bin.txt", b"abc\x00def", "unknown"),  # NUL byte
        ("bad.md", b"\xff\xfe\xfa invalid utf8", "unknown"),
        ("trunc.png", b"\x89PNG\r\n\x1a\n\x00\x00", "image/png"),  # header cannot be parsed
        ("zero.png", png(0, 5), "image/png"),
    ],
)
def test_a06_r04_disguised_and_forbidden_types_are_rejected(
    api: Api, tmp_path: Path, name: str, content: bytes, detected: str
) -> None:
    """15.2: mismatched extension/bytes, SVG, HTML, executables and unreadable heads: 422, and no
    temporary or stored file is left behind."""
    err = assert_error_body(upload(api, name, content), "A06_FILE_TYPE_NOT_ALLOWED", 422)
    assert err["details"]["detected"] == detected
    assert "extension" in err["details"]
    assert part_files(tmp_path) == []
    assert Asset.objects.count() == 0
    assert not (tmp_path / "assets" / "blobs").exists()


def test_a06_r04_svg_is_never_stored_even_under_a_text_name_without_declared_type(api: Api) -> None:
    """SVG content under a text extension is plain text (served as an attachment, sandboxed),
    never as an image: the stored kind is FILE and the mime is text/plain."""
    body = put_asset(api, "notes.txt", b'<svg xmlns="http://www.w3.org/2000/svg"/>')
    assert (body["kind"], body["mime"], body["inline"]) == ("FILE", "text/plain", False)


def test_a06_r04_path_characters_in_the_name_are_dropped(api: Api) -> None:
    """15.2: path parts, separators and control characters never reach the stored name."""
    cases = {
        "../../etc/passwd.png": "passwd.png",
        "C:\\temp\\evil\\pic.png": "pic.png",
        "  ..hidden.png  ": "hidden.png",
        "a\u0000b\u0007c.png": "abc.png",
        "ＵＰ.PNG": "ＵＰ.png",
    }
    for i, (raw, expected) in enumerate(cases.items()):
        body = put_asset(api, raw, png(2 + i, 2))
        assert body["file_name"] == expected, raw
        assert "/" not in body["file_name"] and "\\" not in body["file_name"]


def test_a06_r04_extension_is_set_to_the_canonical_one_and_title_defaults(api: Api) -> None:
    body = put_asset(api, "사진.JPEG", jpeg())
    assert body["file_name"] == "사진.jpg"
    assert body["title"] == "사진"
    titled = put_asset(api, "x.png", png(3, 3), title="  내 그림  ")
    assert titled["title"] == "내 그림"
    long_name = "가" * 300 + ".png"
    assert len(put_asset(api, long_name, png(4, 3))["file_name"]) <= 200


def test_a06_r04_dimension_limits(api: Api, tmp_path: Path) -> None:
    """15.2: one side above 10,000 px or above 40 megapixels: 422 A06_IMAGE_TOO_LARGE."""
    err = assert_error_body(upload(api, "wide.png", png(10_001, 10)), "A06_IMAGE_TOO_LARGE", 422)
    assert (err["details"]["width"], err["details"]["height"]) == (10_001, 10)
    err = assert_error_body(upload(api, "big.png", png(7_000, 6_000)), "A06_IMAGE_TOO_LARGE", 422)
    assert err["details"]["width"] == 7_000
    assert_error_body(upload(api, "tall.jpg", jpeg(10, 12_000)), "A06_IMAGE_TOO_LARGE", 422)
    assert_error_body(upload(api, "g.gif", gif(20_000, 5)), "A06_IMAGE_TOO_LARGE", 422)
    assert_error_body(upload(api, "w.webp", webp_extended(30_000, 4)), "A06_IMAGE_TOO_LARGE", 422)
    assert put_asset(api, "edge.png", png(10_000, 1))["width"] == 10_000  # the boundary is allowed
    assert part_files(tmp_path) == []


def test_a06_r04_size_limits(api: Api, settings: Any, tmp_path: Path) -> None:
    """15.2: file above the limit 413 (stops reading), image above 20 MiB 413, empty file 422."""
    settings.AIBW_ASSET_MAX_BYTES = 2048
    settings.AIBW_ASSET_IMAGE_MAX_BYTES = 1024
    err = assert_error_body(upload(api, "big.pdf", pdf() + b"x" * 5000), "A06_FILE_TOO_LARGE", 413)
    assert err["details"]["limit"] == 2048
    assert part_files(tmp_path) == []
    assert put_asset(api, "ok.pdf", pdf() + b"x" * 1500)["size"] > 1500
    big_image = png(2, 2) + b"\x00" * 1200  # within 2048, above the 1024 image limit
    err = assert_error_body(upload(api, "big.png", big_image), "A06_FILE_TOO_LARGE", 413)
    assert err["details"]["limit"] == 1024
    empty = assert_error_body(upload(api, "empty.txt", b""), "VALIDATION_FAILED", 422)
    assert "file" in empty["details"]["fields"]


def test_a06_r04_declared_content_length_over_the_limit_is_refused_unread(
    api: Api, settings: Any, tmp_path: Path
) -> None:
    """15.2: Content-Length above limit + 64 KiB is a 413 without reading the body."""
    settings.AIBW_ASSET_MAX_BYTES = 1000
    resp = api.client.post(
        f"{API}/assets",
        data=b"x",
        content_type="multipart/form-data; boundary=zz",
        CONTENT_LENGTH=str(1000 + 64 * 1024 + 1),
        HTTP_X_CSRFTOKEN=api.csrf(),
    )
    assert_error_body(resp, "A06_FILE_TOO_LARGE", 413)
    assert part_files(tmp_path) == []


def test_a06_r04_request_shape(api: Api) -> None:
    """15.2: one file in field `file`; JSON bodies are 415; bad titles are 422."""
    resp = api.post(f"{API}/assets", {"file": "x"})
    assert_error_body(resp, "UNSUPPORTED_MEDIA_TYPE", 415)
    no_file = api.client.post(f"{API}/assets", data={"title": "x"}, HTTP_X_CSRFTOKEN=api.csrf())
    assert_error_body(no_file, "VALIDATION_FAILED", 422)
    assert_error_body(upload(api, "a.png", png(), field="document"), "VALIDATION_FAILED", 422)
    two = upload(api, "a.png", png(), extra_files={"second": ("b.png", png(5, 5))})
    assert_error_body(two, "VALIDATION_FAILED", 422)
    assert_error_body(upload(api, "a.png", png(), title=" "), "VALIDATION_FAILED", 422)
    assert_error_body(upload(api, "a.png", png(), title="x" * 256), "VALIDATION_FAILED", 422)
    assert Asset.objects.count() == 0


def test_a06_r04_unknown_extension_is_422_not_415(api: Api) -> None:
    """The contract's code for an unknown type is A06_FILE_TYPE_NOT_ALLOWED (422)."""
    assert_error_body(upload(api, "data.bin", b"\x01\x02\x03"), "A06_FILE_TYPE_NOT_ALLOWED", 422)


def test_a06_r04_upload_needs_login_and_csrf(api: Api, user: Any) -> None:
    anonymous = Api()
    assert_error_body(upload(anonymous, "a.png", png(), csrf=False), "AUTH_REQUIRED", 401)
    assert_error_body(upload(api, "a.png", png(), csrf=False), "CSRF_FAILED", 403)
    assert_error_body(upload(api, "a.png", png(), csrf="wrong"), "CSRF_FAILED", 403)
    assert Asset.objects.count() == 0


def test_a06_dedupe_by_sha256_returns_the_same_asset(
    api: Api, other_api: Api, tmp_path: Path
) -> None:
    """15.2: same owner + same bytes: 200 with the existing asset (title kept); other owners
    get their own asset; the blob is content addressed."""
    first = put_asset(api, "one.png", png(), title="원래 제목")
    again = assert_matches(upload(api, "two.png", png(), title="다른 제목"), "Asset.json", 200)
    assert again["id"] == first["id"] and again["title"] == "원래 제목"
    assert Asset.objects.count() == 1
    foreign = assert_matches(upload(other_api, "one.png", png()), "Asset.json", 202)
    assert foreign["id"] != first["id"]
    row = Asset.objects.get(pk=first["id"])
    blob = tmp_path / "assets" / "blobs" / str(row.owner_id) / row.sha256[:2] / row.sha256
    assert blob.read_bytes() == png()
    assert part_files(tmp_path) == []


def test_a06_dedupe_takes_a_trashed_asset_out_of_the_trash(api: Api) -> None:
    first = put_asset(api, "one.png", png())
    assert api.delete(f"{API}/assets/{first['id']}").status_code == 204
    assert get_trashed(api, first["id"]) is True
    again = assert_matches(upload(api, "one.png", png()), "Asset.json", 200)
    assert again["id"] == first["id"] and again["trashed"] is False


def get_trashed(api: Api, asset_id: str) -> bool:
    return bool(assert_matches(api.get(f"{API}/assets/{asset_id}"), "Asset.json")["trashed"])


def test_a06_dedupe_heals_a_lost_local_copy(api: Api, tmp_path: Path) -> None:
    """Uploading the bytes again after the local file was lost restores the local file."""
    first = put_asset(api, "one.png", png())
    row = Asset.objects.get(pk=first["id"])
    blob = tmp_path / "assets" / "blobs" / str(row.owner_id) / row.sha256[:2] / row.sha256
    blob.unlink()
    again = assert_matches(upload(api, "one.png", png()), "Asset.json", 200)
    assert again["id"] == first["id"] and blob.read_bytes() == png()


def test_a06_owner_limits(api: Api, settings: Any) -> None:
    """15.2: per-owner count and total size, trashed assets included: 422 A06_LIMIT_EXCEEDED."""
    settings.AIBW_ASSET_MAX_COUNT = 2
    put_asset(api, "a.png", png(2, 2))
    trashed = put_asset(api, "b.png", png(3, 3))
    api.delete(f"{API}/assets/{trashed['id']}")
    err = assert_error_body(upload(api, "c.png", png(4, 4)), "A06_LIMIT_EXCEEDED", 422)
    assert err["details"]["limit"] == 2
    settings.AIBW_ASSET_MAX_COUNT = 100
    settings.AIBW_ASSET_QUOTA_BYTES = len(png(2, 2)) + len(png(3, 3)) + 10
    err = assert_error_body(upload(api, "c.png", png(4, 4)), "A06_LIMIT_EXCEEDED", 422)
    assert err["details"]["limit"] == settings.AIBW_ASSET_QUOTA_BYTES


def test_a06_sniff_unit_jpeg_skips_non_frame_markers() -> None:
    """15.2: SOF0~SOF15 except DHT (C4), JPG (C8) and DAC (CC); other segments are skipped."""
    dht = b"\xff\xc4" + b"\x00\x04\x00\x00"
    sof2 = b"\xff\xc2" + b"\x00\x0b\x08\x00\x09\x00\x08\x01\x01\x11\x00"
    data = b"\xff\xd8" + b"\xff\xff" + dht + sof2 + b"\xff\xd9"
    path_dims = _write_and_sniff(data, ".jpg")
    assert path_dims == (8, 9)


def _write_and_sniff(data: bytes, ext: str) -> tuple[int | None, int | None]:
    import tempfile

    with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as handle:
        handle.write(data)
    try:
        found = sniff.sniff(handle.name, ext)
    finally:
        Path(handle.name).unlink()
    return found.width, found.height

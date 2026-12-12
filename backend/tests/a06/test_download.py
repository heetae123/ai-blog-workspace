"""A06-R04 download headers and the local-or-Drive byte path (15.4)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from apps.assets.models import Asset
from apps.drive.adapters import fake_drive
from tests.a03.helpers import Api
from tests.a06.helpers import (
    API,
    get_asset,
    pdf,
    png,
    put_asset,
    text,
    upload_and_run,
)
from tests.helpers import assert_error_body, assert_matches

FIXED = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Accept-Ranges": "none",
    "Cache-Control": "private, max-age=31536000, immutable",
}


def fetch(api: Api, asset_id: str, **params: Any) -> Any:
    return api.get(f"{API}/assets/{asset_id}/download", **params)


def blob_of(asset_id: str, tmp_path: Path) -> Path:
    row = Asset.objects.get(pk=asset_id)
    return tmp_path / "assets" / "blobs" / str(row.owner_id) / row.sha256[:2] / row.sha256


def body_bytes(resp: Any) -> bytes:
    return b"".join(resp.streaming_content)


def test_a06_r04_download_headers_for_an_image(api: Api) -> None:
    """15.4: the fixed security headers, ETag, Content-Type from the stored mime."""
    asset = put_asset(api, '사진 "1".png', png(5, 5))
    resp = fetch(api, asset["id"])
    assert resp.status_code == 200
    assert body_bytes(resp) == png(5, 5)
    for name, value in FIXED.items():
        assert resp[name] == value, name
    assert resp["Content-Type"] == "image/png"
    assert resp["ETag"] == f'"{asset["hash"]}"'
    assert resp["Content-Length"] == str(asset["size"])
    disposition = resp["Content-Disposition"]
    assert disposition.startswith('attachment; filename="')
    assert "filename*=UTF-8''%EC%82%AC%EC%A7%84%20%221%22.png" in disposition
    ascii_part = disposition.split('filename="')[1].split('"; filename*')[0]
    assert ascii_part.isascii() and '"' not in ascii_part and "\\" not in ascii_part
    assert ascii_part == "__ _1_.png"


def test_a06_r04_inline_is_honoured_only_for_images(api: Api) -> None:
    image = put_asset(api, "a.png", png())
    document = put_asset(api, "d.pdf", pdf())
    assert fetch(api, image["id"], disposition="inline")["Content-Disposition"].startswith(
        "inline;"
    )
    assert fetch(api, image["id"], disposition="attachment")["Content-Disposition"].startswith(
        "attachment;"
    )
    shown = fetch(api, document["id"], disposition="inline")
    assert shown.status_code == 200  # not an error: still an attachment
    assert shown["Content-Disposition"].startswith("attachment;")
    assert shown["Content-Type"] == "application/pdf"
    assert document["inline"] is False and image["inline"] is True
    assert_error_body(fetch(api, image["id"], disposition="evil"), "VALIDATION_FAILED", 422)


def test_a06_r04_text_types_carry_a_charset_and_stay_attachments(api: Api) -> None:
    for name, content, mime in (
        ("a.txt", text("한글"), "text/plain"),
        ("a.md", text("# t"), "text/markdown"),
        ("a.csv", text("a,b"), "text/csv"),
        ("a.json", text("{}"), "application/json"),
    ):
        asset = put_asset(api, name, content)
        resp = fetch(api, asset["id"], disposition="inline")
        assert resp["Content-Type"] == f"{mime}; charset=utf-8"
        assert resp["Content-Disposition"].startswith("attachment;")
        assert resp["X-Content-Type-Options"] == "nosniff"


def test_a06_download_conditional_request_and_odd_accept_headers(api: Api) -> None:
    """15.4: If-None-Match equal to the ETag is a 304 with the cache headers; `<img>` Accept
    values and Range requests do not change the answer."""
    asset = put_asset(api, "a.png", png())
    etag = f'"{asset["hash"]}"'
    cached = api.client.get(f"{API}/assets/{asset['id']}/download", HTTP_IF_NONE_MATCH=etag)
    assert cached.status_code == 304 and cached.content == b""
    assert cached["ETag"] == etag and cached["Cache-Control"] == FIXED["Cache-Control"]
    weak = api.client.get(f"{API}/assets/{asset['id']}/download", HTTP_IF_NONE_MATCH=f"W/{etag}")
    assert weak.status_code == 304
    other = api.client.get(f"{API}/assets/{asset['id']}/download", HTTP_IF_NONE_MATCH='"nope"')
    assert other.status_code == 200
    img = api.client.get(
        f"{API}/assets/{asset['id']}/download", HTTP_ACCEPT="image/avif,image/webp,*/*;q=0.8"
    )
    assert img.status_code == 200 and img["Content-Type"] == "image/png"
    only_image = api.client.get(f"{API}/assets/{asset['id']}/download", HTTP_ACCEPT="image/png")
    assert only_image.status_code == 200
    ranged = api.client.get(f"{API}/assets/{asset['id']}/download", HTTP_RANGE="bytes=0-3")
    assert ranged.status_code == 200 and ranged["Accept-Ranges"] == "none"


def test_a06_r04_download_belongs_to_the_owner(api: Api, other_api: Api) -> None:
    """15.1: another user's asset is 404 for every asset endpoint; anonymous is 401."""
    asset = put_asset(api, "a.png", png())
    aid = asset["id"]
    assert_error_body(fetch(other_api, aid), "NOT_FOUND", 404)
    assert_error_body(other_api.get(f"{API}/assets/{aid}"), "NOT_FOUND", 404)
    assert_error_body(other_api.get(f"{API}/assets/{aid}/usage"), "NOT_FOUND", 404)
    assert_error_body(other_api.patch(f"{API}/assets/{aid}", {"title": "x"}), "NOT_FOUND", 404)
    assert_error_body(other_api.delete(f"{API}/assets/{aid}"), "NOT_FOUND", 404)
    assert_error_body(other_api.delete(f"{API}/assets/{aid}?permanent=true"), "NOT_FOUND", 404)
    assert_error_body(other_api.post(f"{API}/assets/{aid}/restore"), "NOT_FOUND", 404)
    assert other_api.get(f"{API}/assets").status_code == 200
    assert assert_matches(other_api.get(f"{API}/assets"), "AssetPage.json")["items"] == []
    assert_error_body(Api().get(f"{API}/assets/{aid}/download"), "AUTH_REQUIRED", 401)
    assert get_asset(api, aid)["id"] == aid  # the owner is unaffected


def test_a06_download_works_in_every_state_and_when_trashed(api: Api) -> None:
    """15.4: PENDING and trashed assets are served (posts that use them must not break)."""
    asset = put_asset(api, "a.png", png())
    assert asset["state"] == "PENDING"
    api.delete(f"{API}/assets/{asset['id']}")
    assert fetch(api, asset["id"]).status_code == 200
    api.delete(f"{API}/assets/{asset['id']}?permanent=true")
    assert_error_body(fetch(api, asset["id"]), "NOT_FOUND", 404)


def test_a06_r03_lost_local_file_is_recovered_from_drive(
    connected: Api, user: Any, tmp_path: Path
) -> None:
    """15.4: with the local file gone, the verified Drive copy is read and written back."""
    asset = upload_and_run(connected, "a.png", png(7, 7))
    assert asset["state"] == "READY"
    path = blob_of(asset["id"], tmp_path)
    path.unlink()
    resp = fetch(connected, asset["id"])
    assert resp.status_code == 200 and body_bytes(resp) == png(7, 7)
    assert path.read_bytes() == png(7, 7)  # the local copy is back


def test_a06_r03_unreadable_asset_is_503_with_a_reason(api: Api, user: Any, tmp_path: Path) -> None:
    """15.4: A06_ASSET_UNAVAILABLE with details.reason for each way the bytes can be missing."""
    from tests.a05.helpers import connect_drive

    pending = put_asset(api, "a.png", png(2, 2))
    blob_of(pending["id"], tmp_path).unlink()
    err = assert_error_body(fetch(api, pending["id"]), "A06_ASSET_UNAVAILABLE", 503)
    assert err["details"]["reason"] == "NOT_UPLOADED" and err["retryable"] is True

    connect_drive(api)
    from tests.a05.helpers import run_jobs

    ready = put_asset(api, "b.png", png(3, 3))
    run_jobs()
    assert get_asset(api, ready["id"])["state"] == "READY"
    blob_of(ready["id"], tmp_path).unlink()

    fake_drive.inject_fault(user.pk, "download", "AUTH")
    err = assert_error_body(fetch(api, ready["id"]), "A06_ASSET_UNAVAILABLE", 503)
    assert err["details"]["reason"] == "REAUTH_REQUIRED"
    api.delete(f"{API}/auth/connections/google_drive")
    err = assert_error_body(fetch(api, ready["id"]), "A06_ASSET_UNAVAILABLE", 503)
    assert err["details"]["reason"] == "DRIVE_NOT_CONNECTED"
    connect_drive(api)
    row = Asset.objects.get(pk=ready["id"])
    assert row.drive_file_id
    fake_drive.external_edit(user.pk, row.drive_file_id, b"tampered")
    err = assert_error_body(fetch(api, ready["id"]), "A06_ASSET_UNAVAILABLE", 503)
    assert err["details"]["reason"] == "HASH_MISMATCH"
    fake_drive.external_edit(user.pk, row.drive_file_id, png(3, 3))
    fake_drive.inject_fault(user.pk, "*", "UNAVAILABLE")
    err = assert_error_body(fetch(api, ready["id"]), "A06_ASSET_UNAVAILABLE", 503)
    assert err["details"]["reason"] == "DRIVE_ERROR"

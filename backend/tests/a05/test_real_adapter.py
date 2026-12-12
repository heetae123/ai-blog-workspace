"""A05-R05 (mocked HTTP): the real Drive v3 adapter's requests, bodies, error mapping.

Nothing here talks to Google; a recording transport stands in for ``urllib``. Whether the real
service accepts these requests (``drive.file`` scope, checksums, ID reservation) is the part that
needs a real account and is recorded as unverified (14.10).
"""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Mapping
from typing import Any

import pytest
from django.core.exceptions import ImproperlyConfigured

from apps.drive import errors
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import (
    FOLDER_MIME,
    MULTIPART_LIMIT,
    DriveAuthError,
    DriveConflict,
    DriveNotFound,
    DrivePermissionError,
    DriveQuotaExceeded,
    DriveRateLimited,
    DriveTimeout,
    DriveTooLarge,
    DriveUnavailable,
)
from apps.drive.adapters.google_drive import (
    GoogleDriveAdapter,
    HttpResponse,
    TransportError,
    TransportTimeout,
    UrllibTransport,
)
from shared.errors import AppError

FILE = {
    "id": "F1",
    "name": "document.json",
    "mimeType": "application/json",
    "parents": ["P1"],
    "trashed": False,
    "size": "12",
    "sha256Checksum": "a" * 64,
    "md5Checksum": "b" * 32,
    "headRevisionId": "rev-2",
    "modifiedTime": "2026-12-12T01:02:03.456Z",
    "appProperties": {"aibw_kind": "post_original"},
    "webViewLink": "https://drive.google.com/file/d/F1/view",
}
TOKEN = "ya29.super-secret-token"


class Recorder:
    def __init__(self, *responses: Any) -> None:
        self.responses = list(responses)
        self.requests: list[dict[str, Any]] = []

    def request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
        max_bytes: int,
    ) -> HttpResponse:
        self.requests.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers),
                "body": body,
                "timeout": timeout,
            }
        )
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def ok(body: Any, status: int = 200, **headers: str) -> HttpResponse:
    raw = body if isinstance(body, bytes) else json.dumps(body).encode()
    return HttpResponse(status, {k.lower().replace("_", "-"): v for k, v in headers.items()}, raw)


def err(status: int, reason: str = "", **headers: str) -> HttpResponse:
    body = {"error": {"code": status, "errors": [{"reason": reason}] if reason else []}}
    return ok(body, status, **headers)


def adapter(*responses: Any) -> tuple[GoogleDriveAdapter, Recorder]:
    rec = Recorder(*responses)
    return GoogleDriveAdapter(token_provider=lambda: TOKEN, transport=rec), rec


def query(request: Mapping[str, Any]) -> dict[str, str]:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(request["url"]).query))


def path(request: Mapping[str, Any]) -> str:
    return urllib.parse.urlsplit(request["url"]).path


def test_a05_r05_about_and_generate_ids() -> None:
    """A05-R05 (mock): GET about?fields=user(...) and files/generateIds with the bearer token."""
    drive, rec = adapter(
        ok({"user": {"permissionId": "perm-1", "emailAddress": "me@example.com"}}),
        ok({"ids": ["i1", "i2", "i3"], "space": "drive"}),
    )
    account = drive.about()
    assert (account.permission_id, account.email) == ("perm-1", "me@example.com")
    assert drive.generate_ids(3) == ("i1", "i2", "i3")
    first, second = rec.requests
    assert first["method"] == "GET" and path(first) == "/drive/v3/about"
    assert query(first)["fields"] == "user(permissionId,emailAddress)"
    assert first["url"].startswith("https://www.googleapis.com/")
    assert first["headers"]["Authorization"] == f"Bearer {TOKEN}"
    assert path(second) == "/drive/v3/files/generateIds" and query(second)["count"] == "3"
    assert first["timeout"] == 30


def test_a05_r05_create_folder_posts_json_with_reserved_id() -> None:
    drive, rec = adapter(ok({**FILE, "id": "R1", "mimeType": FOLDER_MIME, "name": "root"}))
    folder = drive.create_folder(
        file_id="R1", name="root", parent_id=None, app_properties={"aibw_kind": "root"}
    )
    (request,) = rec.requests
    assert request["method"] == "POST" and path(request) == "/drive/v3/files"
    assert request["headers"]["Content-Type"].startswith("application/json")
    sent = json.loads(request["body"])
    assert sent == {
        "id": "R1",
        "name": "root",
        "mimeType": FOLDER_MIME,
        "appProperties": {"aibw_kind": "root"},
    }  # no parents for the top-level folder
    assert "sha256Checksum" in query(request)["fields"] and folder.id == "R1"
    drive, rec = adapter(ok(FILE))
    drive.create_folder(file_id="X", name="posts", parent_id="R1", app_properties={})
    assert json.loads(rec.requests[0]["body"])["parents"] == ["R1"]


def split_multipart(request: Mapping[str, Any]) -> tuple[dict[str, Any], bytes, str]:
    content_type = request["headers"]["Content-Type"]
    assert content_type.startswith("multipart/related; boundary=")
    boundary = content_type.split("boundary=")[1]
    parts = request["body"].split(f"--{boundary}".encode())
    assert parts[0] == b"" and parts[-1] == b"--"
    meta_part, data_part = parts[1], parts[2]
    head, _, meta_body = meta_part.partition(b"\r\n\r\n")
    assert b"application/json" in head
    data_head, _, data_body = data_part.partition(b"\r\n\r\n")
    mime = data_head.decode().split("Content-Type: ")[1].strip()
    return json.loads(meta_body.rstrip(b"\r\n")), data_body[:-2], mime


def test_a05_r05_create_file_uses_multipart_upload() -> None:
    drive, rec = adapter(ok(FILE))
    content = '{"본문":"한글"}'.encode()
    drive.create_file(
        file_id="F1",
        name="document.json",
        parent_id="P1",
        content=content,
        mime_type="application/json",
        app_properties={"aibw_revision": "3"},
        description="제목",
    )
    (request,) = rec.requests
    assert request["method"] == "POST" and path(request) == "/upload/drive/v3/files"
    assert query(request)["uploadType"] == "multipart"
    meta, data, mime = split_multipart(request)
    assert meta == {
        "id": "F1",
        "name": "document.json",
        "parents": ["P1"],
        "mimeType": "application/json",
        "appProperties": {"aibw_revision": "3"},
        "description": "제목",
    }
    assert data == content and mime == "application/json"


def test_a05_r05_update_file_content_patches_upload_endpoint_and_metadata_only_patches_files() -> (
    None
):
    drive, rec = adapter(ok(FILE), ok(FILE))
    drive.update_file(
        "F1",
        content=b"new",
        mime_type="application/json",
        app_properties={"a": "b"},
        description="d",
    )
    drive.update_file("F1", name="renamed")
    content_req, meta_req = rec.requests
    assert content_req["method"] == "PATCH" and path(content_req) == "/upload/drive/v3/files/F1"
    meta, data, _ = split_multipart(content_req)
    assert meta == {"appProperties": {"a": "b"}, "description": "d", "mimeType": "application/json"}
    assert data == b"new"
    assert meta_req["method"] == "PATCH" and path(meta_req) == "/drive/v3/files/F1"
    assert json.loads(meta_req["body"]) == {"name": "renamed"}


def test_a05_r05_large_content_uses_resumable_upload() -> None:
    """14.9 (S3/S4): above 5 MiB the adapter opens a resumable session and PUTs the bytes."""
    big = b"x" * (MULTIPART_LIMIT + 1)
    session = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=U1"
    drive, rec = adapter(ok({}, 200, Location=session), ok({**FILE, "size": str(len(big))}))
    remote = drive.create_file(
        file_id="F1",
        name="big.bin",
        parent_id="P1",
        content=big,
        mime_type="application/octet-stream",
        app_properties={},
    )
    start, put = rec.requests
    assert start["method"] == "POST" and query(start)["uploadType"] == "resumable"
    assert start["headers"]["X-Upload-Content-Type"] == "application/octet-stream"
    assert start["headers"]["X-Upload-Content-Length"] == str(len(big))
    assert json.loads(start["body"])["id"] == "F1" and json.loads(start["body"])["parents"] == [
        "P1"
    ]
    assert put["method"] == "PUT" and put["url"] == session and put["body"] == big
    assert put["headers"]["Authorization"] == f"Bearer {TOKEN}"
    assert remote.size == len(big)
    # the boundary: exactly 5 MiB still goes multipart
    drive, rec = adapter(ok(FILE))
    drive.create_file(
        file_id="F2",
        name="n",
        parent_id="P1",
        content=b"y" * MULTIPART_LIMIT,
        mime_type="text/plain",
        app_properties={},
    )
    assert len(rec.requests) == 1 and query(rec.requests[0])["uploadType"] == "multipart"
    # update goes through PATCH on the resumable endpoint
    drive, rec = adapter(ok({}, 200, Location=session), ok(FILE))
    drive.update_file("F1", content=big, mime_type="application/octet-stream")
    assert (
        rec.requests[0]["method"] == "PATCH"
        and path(rec.requests[0]) == "/upload/drive/v3/files/F1"
    )
    assert query(rec.requests[0])["uploadType"] == "resumable"
    # a missing session URI is an error, not a silent success
    drive, _ = adapter(ok({}, 200))
    with pytest.raises(DriveUnavailable):
        drive.create_file(
            file_id="F3",
            name="n",
            parent_id="P",
            content=big,
            mime_type="text/plain",
            app_properties={},
        )


def test_a05_r05_read_operations_urls_and_parsing() -> None:
    drive, rec = adapter(
        ok(FILE),
        ok(b"BODY", 200),
        ok(b"OLD", 200),
        ok({"files": [FILE], "nextPageToken": "T2"}),
        ok({"revisions": [{"id": "1", "modifiedTime": "2026-12-12T01:00:00Z", "size": "5"}]}),
        ok({"files": []}),
        ok({"id": "F1", "trashed": True}),
    )
    remote = drive.get_file("F1")
    assert remote.sha256 == "a" * 64 and remote.size == 12 and remote.head_revision_id == "rev-2"
    assert remote.modified_time.year == 2026 and remote.fingerprint == "a" * 64
    assert remote.parents == ("P1",) and remote.web_view_link
    assert drive.download("F1") == b"BODY"
    assert drive.download("F1", revision_id="r/1") == b"OLD"
    files, token = drive.list_children("P'1", page_token="T1", page_size=50)
    assert [f.id for f in files] == ["F1"] and token == "T2"
    revisions, _ = drive.list_revisions("F1")
    assert revisions[0].size == 5 and revisions[0].id == "1"
    drive.find_by_property("aibw_kind", "root")
    drive.trash_file("F1")
    reqs = rec.requests
    assert path(reqs[0]) == "/drive/v3/files/F1" and "sha256Checksum" in query(reqs[0])["fields"]
    assert path(reqs[1]) == "/drive/v3/files/F1" and query(reqs[1]) == {"alt": "media"}
    assert path(reqs[2]) == "/drive/v3/files/F1/revisions/r%2F1"
    assert query(reqs[3])["q"] == "'P\\'1' in parents and trashed=false"
    assert query(reqs[3])["pageToken"] == "T1" and query(reqs[3])["pageSize"] == "50"
    assert path(reqs[4]) == "/drive/v3/files/F1/revisions"
    assert "appProperties has" in query(reqs[5])["q"] and "'aibw_kind'" in query(reqs[5])["q"]
    assert reqs[6]["method"] == "PATCH" and json.loads(reqs[6]["body"]) == {"trashed": True}


def test_a05_r05_download_size_limit() -> None:
    drive, _ = adapter(ok(b"x" * 11))
    with pytest.raises(DriveTooLarge):
        drive.download("F1", max_bytes=10)


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (err(401), DriveAuthError),
        (err(403, "rateLimitExceeded"), DriveRateLimited),
        (err(403, "userRateLimitExceeded"), DriveRateLimited),
        (err(429), DriveRateLimited),
        (err(403, "storageQuotaExceeded"), DriveQuotaExceeded),
        (err(403, "forbidden"), DrivePermissionError),
        (err(403), DrivePermissionError),
        (err(404, "notFound"), DriveNotFound),
        (err(409, "conflict"), DriveConflict),
        (err(500), DriveUnavailable),
        (err(503), DriveUnavailable),
        (err(400, "invalid"), DriveUnavailable),
        (HttpResponse(502, {}, b"<html>bad gateway</html>"), DriveUnavailable),
    ],
)
def test_a05_r04_error_mapping(response: HttpResponse, expected: type[Exception]) -> None:
    """A05-R04 (mock): HTTP status + Google error reason -> adapter exception (14.4)."""
    drive, _ = adapter(response)
    with pytest.raises(expected) as caught:
        drive.get_file("F1")
    assert TOKEN not in str(caught.value) and TOKEN not in repr(caught.value)


def test_a05_r04_retry_after_and_permission_reason() -> None:
    drive, _ = adapter(err(429, "", **{"Retry-After": "75"}))
    with pytest.raises(DriveRateLimited) as caught:
        drive.get_file("F1")
    assert caught.value.retry_after_seconds == 75
    drive, _ = adapter(err(403, "rateLimitExceeded"))
    with pytest.raises(DriveRateLimited) as caught:
        drive.get_file("F1")
    assert caught.value.retry_after_seconds == 30  # default without the header
    drive, _ = adapter(err(429, "", **{"Retry-After": "999999"}))
    with pytest.raises(DriveRateLimited) as caught:
        drive.get_file("F1")
    assert caught.value.retry_after_seconds == 3600
    drive, _ = adapter(err(403, "insufficientFilePermissions"))
    with pytest.raises(DrivePermissionError) as perm:
        drive.get_file("F1")
    assert perm.value.reason == "insufficientFilePermissions"


def test_a05_r04_transport_failures_and_bad_bodies() -> None:
    drive, _ = adapter(TransportTimeout("t"))
    with pytest.raises(DriveTimeout):
        drive.get_file("F1")
    drive, _ = adapter(TransportError("dns"))
    with pytest.raises(DriveUnavailable):
        drive.get_file("F1")
    drive, _ = adapter(ok(b"not json", 200))
    with pytest.raises(DriveUnavailable):
        drive.get_file("F1")
    drive, _ = adapter(ok([1, 2], 200))
    with pytest.raises(DriveUnavailable):
        drive.get_file("F1")
    drive, _ = adapter(ok({"unexpected": True}, 200))
    with pytest.raises(DriveUnavailable):
        drive.get_file("F1")


def test_a05_r04_one_request_is_one_attempt_and_token_is_read_per_request() -> None:
    """No retry inside the adapter (A09 retries) and the token comes from A10 every time."""
    tokens = iter(["t1", "t2"])
    rec = Recorder(err(500), ok(FILE))
    drive = GoogleDriveAdapter(token_provider=lambda: next(tokens), transport=rec)
    with pytest.raises(DriveUnavailable):
        drive.get_file("F1")
    assert len(rec.requests) == 1
    drive.get_file("F1")
    assert [r["headers"]["Authorization"] for r in rec.requests] == ["Bearer t1", "Bearer t2"]

    # an A10 refusal passes through untouched
    def refuse() -> str:
        raise AppError("A10_CONNECTION_REAUTH_REQUIRED", 409, "재연결 필요")

    with pytest.raises(AppError) as caught:
        GoogleDriveAdapter(token_provider=refuse, transport=Recorder()).get_file("F1")
    assert caught.value.code == "A10_CONNECTION_REAUTH_REQUIRED"


def test_a05_r05_urllib_transport_refuses_plain_http() -> None:
    with pytest.raises(TransportError):
        UrllibTransport().request(
            "GET",
            "http://www.googleapis.com/drive/v3/about",
            headers={},
            body=None,
            timeout=1,
            max_bytes=10,
        )


@pytest.mark.parametrize(
    ("exc", "code", "status", "retryable"),
    [
        (DriveRateLimited(42), "RATE_LIMITED", 429, True),
        (DriveQuotaExceeded("q"), "A05_DRIVE_QUOTA_EXCEEDED", 507, False),
        (DrivePermissionError("x"), "A05_DRIVE_PERMISSION_DENIED", 502, False),
        (DriveTimeout("t"), "A05_DRIVE_API_TIMEOUT", 504, True),
        (DriveUnavailable("u"), "EXTERNAL_SERVICE_ERROR", 502, True),
        (DriveNotFound("n"), "A05_ORIGINAL_MISSING", 502, False),
        (DriveTooLarge("l"), "A05_ORIGINAL_INVALID", 502, False),
    ],
)
def test_a05_r04_adapter_errors_map_to_the_contract_codes(
    exc: Exception, code: str, status: int, retryable: bool
) -> None:
    """14.9: the table of Drive responses and the application error codes."""
    import uuid

    mapped = errors.to_app_error(exc, uuid.uuid4())  # type: ignore[arg-type]
    assert (mapped.code, mapped.http_status, mapped.retryable) == (code, status, retryable)
    if isinstance(exc, DriveRateLimited):
        assert mapped.details == {"retry_after_seconds": 42}


def test_a05_get_adapter_follows_the_external_mode(settings: Any, user: Any) -> None:
    """PLAN 3: fake only in TEST; real mode builds the Google adapter bound to A10's token."""
    from apps.drive.adapters.fake_drive import FakeDriveAdapter

    assert isinstance(get_adapter(user.pk), FakeDriveAdapter)
    settings.APP_ENV = "STAGING"
    with pytest.raises(ImproperlyConfigured):
        get_adapter(user.pk)
    settings.AIBW_EXTERNAL_MODE = "real"
    real = get_adapter(user.pk)
    assert isinstance(real, GoogleDriveAdapter)
    with pytest.raises(AppError) as caught:  # no Drive connection: A10 says so
        real.token_provider()
    assert caught.value.code == "A10_CONNECTION_NOT_CONNECTED"


def test_a05_fake_mode_is_rejected_outside_test_at_settings_level() -> None:
    """PLAN 3 / MODULE_CONTRACTS 7: AIBW_EXTERNAL_MODE=fake is refused unless APP_ENV=TEST."""
    from config.env import validate_external_mode

    assert validate_external_mode("TEST", "fake") == "fake"
    assert validate_external_mode("TEST", None) == "fake"
    for env in ("STAGING", "PROD"):
        with pytest.raises(ImproperlyConfigured):
            validate_external_mode(env, "fake")
        assert validate_external_mode(env, None) == "real"

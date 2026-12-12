"""Google Drive API v3 over ``urllib`` (MODULE_CONTRACTS 14.4). No new dependency.

The HTTP layer sits behind ``Transport`` so tests can replace it. One request is one attempt: retry
is the job layer's business (A09). Tokens, file content and response bodies are never logged and
never put into exception messages.
"""

from __future__ import annotations

import json
import secrets
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

from apps.drive.adapters.base import (
    DEFAULT_MAX_BYTES,
    FOLDER_MIME,
    JSON_MIME,
    MULTIPART_LIMIT,
    DriveAccount,
    DriveAuthError,
    DriveConflict,
    DriveError,
    DriveNotFound,
    DrivePermissionError,
    DriveQuotaExceeded,
    DriveRateLimited,
    DriveTimeout,
    DriveTooLarge,
    DriveUnavailable,
    RemoteFile,
    RemoteRevision,
)

BASE_URL = "https://www.googleapis.com"
TIMEOUT_SECONDS = 30
DEFAULT_RETRY_AFTER = 30
FILE_FIELDS = (
    "id,name,mimeType,parents,trashed,size,sha256Checksum,md5Checksum,headRevisionId,"
    "modifiedTime,appProperties,webViewLink"
)
_RATE_REASONS = {"rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded"}
_QUOTA_REASONS = {"storageQuotaExceeded", "quotaExceeded"}
_JSON_LIMIT = 16 * 1024 * 1024


class TransportTimeout(Exception):  # noqa: N818
    pass


class TransportError(Exception):
    pass


@dataclass(frozen=True)
class HttpResponse:
    status: int
    headers: Mapping[str, str]  # lower-case names
    body: bytes


class Transport(Protocol):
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
        """Raises TransportTimeout / TransportError; HTTP error statuses are returned."""
        ...


class UrllibTransport:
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
        if not url.startswith("https://"):
            raise TransportError("only https is allowed")
        req = urllib.request.Request(url, data=body, method=method, headers=dict(headers))
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return HttpResponse(
                    resp.status,
                    {k.lower(): v for k, v in resp.headers.items()},
                    resp.read(max_bytes + 1),
                )
        except urllib.error.HTTPError as exc:
            try:
                return HttpResponse(
                    exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read(65536)
                )
            finally:
                exc.close()
        except TimeoutError as exc:
            raise TransportTimeout(type(exc).__name__) from exc
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                raise TransportTimeout("timeout") from exc
            raise TransportError(type(exc.reason).__name__) from exc
        except OSError as exc:
            raise TransportError(type(exc).__name__) from exc


def parse_time(value: Any) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(UTC)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _remote_file(data: Mapping[str, Any]) -> RemoteFile:
    size = data.get("size")
    return RemoteFile(
        id=str(data["id"]),
        name=str(data.get("name", "")),
        mime_type=str(data.get("mimeType", "")),
        parents=tuple(str(p) for p in data.get("parents", ())),
        trashed=bool(data.get("trashed", False)),
        size=int(size) if size is not None else None,
        sha256=data.get("sha256Checksum"),
        md5=data.get("md5Checksum"),
        head_revision_id=data.get("headRevisionId"),
        modified_time=parse_time(data.get("modifiedTime")),
        app_properties=dict(data.get("appProperties") or {}),
        web_view_link=data.get("webViewLink"),
    )


def _quote_query(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


@dataclass
class GoogleDriveAdapter:
    token_provider: Callable[[], str]
    transport: Transport = field(default_factory=UrllibTransport)
    base_url: str = BASE_URL
    timeout: float = TIMEOUT_SECONDS

    # --- plumbing ------------------------------------------------------------------------
    def _send(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        body: bytes | None = None,
        max_bytes: int = _JSON_LIMIT,
    ) -> HttpResponse:
        all_headers = {"Authorization": f"Bearer {self.token_provider()}", **(headers or {})}
        try:
            resp = self.transport.request(
                method,
                url,
                headers=all_headers,
                body=body,
                timeout=self.timeout,
                max_bytes=max_bytes,
            )
        except TransportTimeout as exc:
            raise DriveTimeout("timeout") from exc
        except TransportError as exc:
            raise DriveUnavailable("network error") from exc
        if resp.status >= 400:
            raise self._error(resp)
        return resp

    @staticmethod
    def _error(resp: HttpResponse) -> DriveError:
        reason = ""
        try:
            parsed = json.loads(resp.body)
            errors = parsed.get("error", {}).get("errors") or []
            if errors and isinstance(errors[0], dict):
                reason = str(errors[0].get("reason", ""))
            elif isinstance(parsed.get("error"), dict):
                reason = str(parsed["error"].get("status", ""))
        except (ValueError, AttributeError):
            pass
        status = resp.status
        if status == 401:
            return DriveAuthError("unauthorized")
        if status == 429 or (status == 403 and reason in _RATE_REASONS):
            return DriveRateLimited(_retry_after(resp))
        if status == 403 and reason in _QUOTA_REASONS:
            return DriveQuotaExceeded("quota")
        if status == 403:
            return DrivePermissionError(reason[:60])
        if status == 404:
            return DriveNotFound("not found")
        if status == 409:
            return DriveConflict("already exists")
        return DriveUnavailable(f"http {status}")

    def _json(self, resp: HttpResponse) -> dict[str, Any]:
        try:
            parsed = json.loads(resp.body)
        except ValueError as exc:
            raise DriveUnavailable("response is not JSON") from exc
        if not isinstance(parsed, dict):
            raise DriveUnavailable("response is not an object")
        return parsed

    def _url(self, path: str, **query: str) -> str:
        qs = urllib.parse.urlencode(query)
        return f"{self.base_url}{path}" + (f"?{qs}" if qs else "")

    def _file(self, resp: HttpResponse) -> RemoteFile:
        try:
            return _remote_file(self._json(resp))
        except (KeyError, ValueError, TypeError) as exc:
            raise DriveUnavailable("unexpected file resource") from exc

    # --- account and ids -----------------------------------------------------------------
    def about(self) -> DriveAccount:
        resp = self._send(
            "GET", self._url("/drive/v3/about", fields="user(permissionId,emailAddress)")
        )
        user = self._json(resp).get("user") or {}
        return DriveAccount(str(user.get("permissionId", "")), str(user.get("emailAddress", "")))

    def generate_ids(self, count: int) -> tuple[str, ...]:
        resp = self._send(
            "GET",
            self._url("/drive/v3/files/generateIds", count=str(count), space="drive"),
        )
        ids = self._json(resp).get("ids") or []
        if len(ids) < count:
            raise DriveUnavailable("too few ids")
        return tuple(str(i) for i in ids[:count])

    # --- create / update -----------------------------------------------------------------
    def create_folder(
        self,
        *,
        file_id: str,
        name: str,
        parent_id: str | None,
        app_properties: Mapping[str, str],
    ) -> RemoteFile:
        meta: dict[str, Any] = {
            "id": file_id,
            "name": name,
            "mimeType": FOLDER_MIME,
            "appProperties": dict(app_properties),
        }
        if parent_id:
            meta["parents"] = [parent_id]
        resp = self._send(
            "POST",
            self._url("/drive/v3/files", fields=FILE_FIELDS),
            headers={"Content-Type": "application/json; charset=UTF-8"},
            body=json.dumps(meta).encode("utf-8"),
        )
        return self._file(resp)

    def create_file(
        self,
        *,
        file_id: str,
        name: str,
        parent_id: str,
        content: bytes,
        mime_type: str,
        app_properties: Mapping[str, str],
        description: str | None = None,
    ) -> RemoteFile:
        meta: dict[str, Any] = {
            "id": file_id,
            "name": name,
            "parents": [parent_id],
            "mimeType": mime_type,
            "appProperties": dict(app_properties),
        }
        if description is not None:
            meta["description"] = description
        return self._upload("POST", "/upload/drive/v3/files", meta, content, mime_type)

    def update_file(
        self,
        file_id: str,
        *,
        content: bytes | None = None,
        mime_type: str | None = None,
        name: str | None = None,
        app_properties: Mapping[str, str] | None = None,
        description: str | None = None,
    ) -> RemoteFile:
        meta: dict[str, Any] = {}
        if name is not None:
            meta["name"] = name
        if app_properties is not None:
            meta["appProperties"] = dict(app_properties)
        if description is not None:
            meta["description"] = description
        if content is None:
            resp = self._send(
                "PATCH",
                self._url(
                    f"/drive/v3/files/{urllib.parse.quote(file_id, safe='')}", fields=FILE_FIELDS
                ),
                headers={"Content-Type": "application/json; charset=UTF-8"},
                body=json.dumps(meta).encode("utf-8"),
            )
            return self._file(resp)
        if mime_type is not None:
            meta["mimeType"] = mime_type
        return self._upload(
            "PATCH",
            f"/upload/drive/v3/files/{urllib.parse.quote(file_id, safe='')}",
            meta,
            content,
            mime_type or JSON_MIME,
        )

    def _upload(
        self, method: str, path: str, meta: Mapping[str, Any], content: bytes, mime_type: str
    ) -> RemoteFile:
        if len(content) > MULTIPART_LIMIT:
            return self._resumable(method, path, meta, content, mime_type)
        boundary = "aibw-" + secrets.token_hex(16)
        head = (
            f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{json.dumps(dict(meta))}\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n"
        ).encode()
        body = head + content + f"\r\n--{boundary}--".encode()
        resp = self._send(
            method,
            self._url(path, uploadType="multipart", fields=FILE_FIELDS),
            headers={"Content-Type": f"multipart/related; boundary={boundary}"},
            body=body,
        )
        return self._file(resp)

    def _resumable(
        self, method: str, path: str, meta: Mapping[str, Any], content: bytes, mime_type: str
    ) -> RemoteFile:
        """Resumable upload: open a session with the metadata, then send the bytes in one PUT."""
        start = self._send(
            method,
            self._url(path, uploadType="resumable", fields=FILE_FIELDS),
            headers={
                "Content-Type": "application/json; charset=UTF-8",
                "X-Upload-Content-Type": mime_type,
                "X-Upload-Content-Length": str(len(content)),
            },
            body=json.dumps(dict(meta)).encode("utf-8"),
        )
        session = start.headers.get("location")
        if not session or not session.startswith("https://"):
            raise DriveUnavailable("no upload session")
        resp = self._send(
            "PUT",
            session,
            headers={"Content-Type": mime_type, "Content-Length": str(len(content))},
            body=content,
        )
        return self._file(resp)

    # --- read ----------------------------------------------------------------------------
    def get_file(self, file_id: str) -> RemoteFile:
        resp = self._send(
            "GET",
            self._url(
                f"/drive/v3/files/{urllib.parse.quote(file_id, safe='')}", fields=FILE_FIELDS
            ),
        )
        return self._file(resp)

    def download(
        self,
        file_id: str,
        *,
        revision_id: str | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
    ) -> bytes:
        quoted = urllib.parse.quote(file_id, safe="")
        path = f"/drive/v3/files/{quoted}"
        if revision_id is not None:
            path += f"/revisions/{urllib.parse.quote(revision_id, safe='')}"
        resp = self._send("GET", self._url(path, alt="media"), max_bytes=max_bytes)
        if len(resp.body) > max_bytes:
            raise DriveTooLarge("file is larger than allowed")
        return resp.body

    def list_children(
        self, parent_id: str, *, page_token: str | None = None, page_size: int = 100
    ) -> tuple[list[RemoteFile], str | None]:
        return self._list(
            f"'{_quote_query(parent_id)}' in parents and trashed=false", page_token, page_size
        )

    def find_by_property(
        self, key: str, value: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteFile], str | None]:
        query = (
            f"appProperties has {{ key='{_quote_query(key)}' and value='{_quote_query(value)}' }}"
            " and trashed=false"
        )
        return self._list(query, page_token, 100)

    def _list(
        self, query: str, page_token: str | None, page_size: int
    ) -> tuple[list[RemoteFile], str | None]:
        params = {
            "q": query,
            "pageSize": str(page_size),
            "fields": f"nextPageToken,files({FILE_FIELDS})",
            "orderBy": "name",
        }
        if page_token:
            params["pageToken"] = page_token
        data = self._json(self._send("GET", self._url("/drive/v3/files", **params)))
        try:
            files = [_remote_file(f) for f in data.get("files", [])]
        except (KeyError, ValueError, TypeError) as exc:
            raise DriveUnavailable("unexpected file list") from exc
        return files, data.get("nextPageToken") or None

    def list_revisions(
        self, file_id: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteRevision], str | None]:
        params = {"fields": "nextPageToken,revisions(id,modifiedTime,size)", "pageSize": "200"}
        if page_token:
            params["pageToken"] = page_token
        data = self._json(
            self._send(
                "GET",
                self._url(
                    f"/drive/v3/files/{urllib.parse.quote(file_id, safe='')}/revisions", **params
                ),
            )
        )
        revisions = [
            RemoteRevision(
                id=str(r["id"]),
                modified_time=parse_time(r.get("modifiedTime")),
                size=int(r["size"]) if r.get("size") is not None else None,
            )
            for r in data.get("revisions", [])
        ]
        return revisions, data.get("nextPageToken") or None

    def trash_file(self, file_id: str) -> None:
        self._send(
            "PATCH",
            self._url(
                f"/drive/v3/files/{urllib.parse.quote(file_id, safe='')}", fields="id,trashed"
            ),
            headers={"Content-Type": "application/json; charset=UTF-8"},
            body=json.dumps({"trashed": True}).encode("utf-8"),
        )


def _retry_after(resp: HttpResponse) -> int:
    raw = resp.headers.get("retry-after", "")
    try:
        return max(1, min(int(raw), 3600))
    except ValueError:
        return DEFAULT_RETRY_AFTER

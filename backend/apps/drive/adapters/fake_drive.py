"""TEST-only Drive adapter (MODULE_CONTRACTS 7 and 14.4). A complete implementation of the
``DriveAdapter`` Protocol, not a stub: files, IDs, revisions, checksums and the trash behave like
Drive. State lives in files under ``settings.AIBW_DATA_DIR/fake_drive/<owner_id>/`` so the API
process and the worker share it:

    files/<id>.json         file metadata (including its revision list)
    blobs/<id>/<revision>   content of one revision
    faults.json             injected failures and options (see ``inject_fault``)

The fake never makes a network call. It still asks A10 for the access token on every operation, so
connection states (``REAUTH_REQUIRED`` ...) reach the sync code exactly as with the real adapter.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypeVar

from django.conf import settings

from apps.accounts.interfaces import connection_status, get_access_token
from apps.drive.adapters.base import (
    DEFAULT_MAX_BYTES,
    FOLDER_MIME,
    DriveAccount,
    DriveAuthError,
    DriveConflict,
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

T = TypeVar("T")
_LOCK = threading.RLock()

FAULT_ERRORS = (
    "TIMEOUT",
    "AUTH",
    "RATE_LIMIT",
    "PERMISSION",
    "NOT_FOUND",
    "UNAVAILABLE",
    "QUOTA",
    "LOST_RESPONSE",
    "CORRUPT_WRITE",
)
WRITE_OPS = ("create_folder", "create_file", "update_file", "trash_file")


def _root(owner_id: uuid.UUID) -> Path:
    return Path(settings.AIBW_DATA_DIR) / "fake_drive" / str(owner_id)


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(data, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


# --- test controls ----------------------------------------------------------------------------


def inject_fault(owner_id: uuid.UUID, op: str, error: str, times: int = 1) -> None:
    """Make the next ``times`` calls of ``op`` (``"*"`` = any) fail with ``error``.

    ``LOST_RESPONSE`` applies the operation and then raises ``DriveUnavailable``;
    ``CORRUPT_WRITE`` stores altered content (the call itself succeeds).
    """
    if error not in FAULT_ERRORS:
        raise ValueError(f"unknown fault {error!r}")
    with _LOCK:
        state = _read_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})
        state["faults"].append({"op": op, "error": error, "times": times})
        _write_json(_root(owner_id) / "faults.json", state)


def set_option(owner_id: uuid.UUID, name: str, value: Any) -> None:
    """Options: ``no_checksum`` (Drive gives no sha256Checksum), ``retry_after`` (seconds)."""
    with _LOCK:
        state = _read_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})
        state["options"][name] = value
        _write_json(_root(owner_id) / "faults.json", state)


def clear_faults(owner_id: uuid.UUID) -> None:
    with _LOCK:
        _write_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})


def external_edit(owner_id: uuid.UUID, file_id: str, content: bytes) -> None:
    """Someone edits the file in Drive: a new revision with other content."""
    with _LOCK:
        store = _Store(owner_id)
        meta = store.meta(file_id)
        if meta is None:
            raise KeyError(file_id)
        store.write_revision(meta, content)


def external_trash(owner_id: uuid.UUID, file_id: str) -> None:
    with _LOCK:
        store = _Store(owner_id)
        meta = store.meta(file_id)
        if meta is None:
            raise KeyError(file_id)
        meta["trashed"] = True
        store.save(meta)


def external_delete(owner_id: uuid.UUID, file_id: str) -> None:
    """Permanently delete a file; a folder takes everything below it along (as in Drive)."""
    with _LOCK:
        store = _Store(owner_id)
        path = store.files / f"{file_id}.json"
        if not path.exists():
            raise KeyError(file_id)
        path.unlink()
        for child in list(store.files.glob("*.json")):
            try:
                meta = json.loads(child.read_text(encoding="utf-8"))
            except FileNotFoundError:  # removed together with a deleted ancestor
                continue
            if file_id in meta["parents"]:
                external_delete(owner_id, str(meta["id"]))


def file_ids(
    owner_id: uuid.UUID, *, kind: str | None = None, include_trashed: bool = False
) -> list[str]:
    """IDs of existing files (optionally only one ``aibw_kind``), for assertions."""
    store = _Store(owner_id)
    result = []
    for path in sorted(store.files.glob("*.json")):
        meta = json.loads(path.read_text(encoding="utf-8"))
        if not include_trashed and store.effectively_trashed(meta):
            continue
        if kind is None or meta["app_properties"].get("aibw_kind") == kind:
            result.append(str(meta["id"]))
    return result


def read_content(owner_id: uuid.UUID, file_id: str) -> bytes:
    store = _Store(owner_id)
    meta = store.meta(file_id)
    if meta is None:
        raise KeyError(file_id)
    return store.blob(meta, meta["head_revision_id"])


def get_meta(owner_id: uuid.UUID, file_id: str) -> dict[str, Any] | None:
    return _Store(owner_id).meta(file_id)


# --- storage ----------------------------------------------------------------------------------


class _Store:
    def __init__(self, owner_id: uuid.UUID) -> None:
        self.owner_id = owner_id
        self.root = _root(owner_id)
        self.files = self.root / "files"
        self.blobs = self.root / "blobs"

    def meta(self, file_id: str) -> dict[str, Any] | None:
        data = _read_json(self.files / f"{file_id}.json", None)
        return data if isinstance(data, dict) else None

    def save(self, meta: dict[str, Any]) -> None:
        _write_json(self.files / f"{meta['id']}.json", meta)

    def blob(self, meta: Mapping[str, Any], revision_id: str) -> bytes:
        return (self.blobs / str(meta["id"]) / revision_id).read_bytes()

    def write_revision(self, meta: dict[str, Any], content: bytes) -> None:
        revisions = meta["revisions"]
        revision_id = str(len(revisions) + 1)
        directory = self.blobs / str(meta["id"])
        directory.mkdir(parents=True, exist_ok=True)
        (directory / revision_id).write_bytes(content)
        revisions.append(
            {
                "id": revision_id,
                "modified_time": datetime.now(UTC).isoformat(),
                "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
                "md5": hashlib.md5(content, usedforsecurity=False).hexdigest(),
            }
        )
        meta["head_revision_id"] = revision_id
        self.save(meta)

    def effectively_trashed(self, meta: Mapping[str, Any]) -> bool:
        seen = 0
        current: Mapping[str, Any] | None = meta
        while current is not None and seen < 20:
            if current.get("trashed"):
                return True
            parents = current.get("parents") or []
            current = self.meta(parents[0]) if parents else None
            seen += 1
        return False


def _faults(owner_id: uuid.UUID) -> dict[str, Any]:
    state = _read_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})
    return dict(state)


class FakeDriveAdapter:
    def __init__(self, owner_id: uuid.UUID) -> None:
        self.owner_id = owner_id
        self.store = _Store(owner_id)
        self._corrupt = False
        self._options: dict[str, Any] = {}

    # --- plumbing ------------------------------------------------------------------------
    def _run(self, op: str, work: Callable[[], T]) -> T:
        get_access_token(self.owner_id, "GOOGLE_DRIVE")  # connection state reaches us as in real
        with _LOCK:
            state = _faults(self.owner_id)
            fault = None
            for item in state["faults"]:
                if item["op"] in (op, "*") and item["times"] > 0:
                    item["times"] -= 1
                    fault = item["error"]
                    _write_json(_root(self.owner_id) / "faults.json", state)
                    break
            if fault in ("TIMEOUT", "AUTH", "RATE_LIMIT", "PERMISSION", "NOT_FOUND", "QUOTA"):
                raise _raise(fault, state["options"])
            if fault == "UNAVAILABLE":
                raise DriveUnavailable("injected")
            self._corrupt = fault == "CORRUPT_WRITE"
            self._options = state["options"]
            result = work()
            if fault == "LOST_RESPONSE":
                raise DriveUnavailable("response lost")
            return result

    def _remote(self, meta: Mapping[str, Any]) -> RemoteFile:
        head = next(r for r in meta["revisions"] if r["id"] == meta["head_revision_id"])
        is_folder = meta["mime_type"] == FOLDER_MIME
        no_sum = bool(self._options.get("no_checksum"))
        return RemoteFile(
            id=str(meta["id"]),
            name=str(meta["name"]),
            mime_type=str(meta["mime_type"]),
            parents=tuple(meta["parents"]),
            trashed=self.store.effectively_trashed(meta),
            size=None if is_folder else int(head["size"]),
            sha256=None if is_folder or no_sum else str(head["sha256"]),
            md5=None if is_folder or no_sum else str(head["md5"]),
            head_revision_id=str(meta["head_revision_id"]),
            modified_time=datetime.fromisoformat(head["modified_time"]),
            app_properties=dict(meta["app_properties"]),
            web_view_link=(
                f"https://drive.google.com/drive/folders/{meta['id']}"
                if is_folder
                else f"https://drive.google.com/file/d/{meta['id']}/view"
            ),
        )

    def _require(self, file_id: str) -> dict[str, Any]:
        meta = self.store.meta(file_id)
        if meta is None:
            raise DriveNotFound("not found")
        return meta

    def _new(
        self,
        *,
        file_id: str,
        name: str,
        mime_type: str,
        parent_id: str | None,
        content: bytes,
        app_properties: Mapping[str, str],
        description: str | None,
    ) -> dict[str, Any]:
        if self.store.meta(file_id) is not None:
            raise DriveConflict("already exists")
        if parent_id is not None:
            parent = self.store.meta(parent_id)
            if parent is None or self.store.effectively_trashed(parent):
                raise DriveNotFound("parent not found")
        meta: dict[str, Any] = {
            "id": file_id,
            "name": name,
            "mime_type": mime_type,
            "parents": [parent_id] if parent_id else [],
            "trashed": False,
            "app_properties": dict(app_properties),
            "description": description,
            "revisions": [],
            "head_revision_id": "",
        }
        self.store.write_revision(meta, self._tamper(content))
        return meta

    def _tamper(self, content: bytes) -> bytes:
        return content + b" " if self._corrupt else content

    # --- Protocol ------------------------------------------------------------------------
    def about(self) -> DriveAccount:
        def work() -> DriveAccount:
            label = connection_status(self.owner_id, "GOOGLE_DRIVE").account_label or "unknown"
            return DriveAccount(f"perm-{label}", label)

        return self._run("about", work)

    def generate_ids(self, count: int) -> tuple[str, ...]:
        return self._run(
            "generate_ids", lambda: tuple("fk" + uuid.uuid4().hex for _ in range(count))
        )

    def create_folder(
        self,
        *,
        file_id: str,
        name: str,
        parent_id: str | None,
        app_properties: Mapping[str, str],
    ) -> RemoteFile:
        def work() -> RemoteFile:
            meta = self._new(
                file_id=file_id,
                name=name,
                mime_type=FOLDER_MIME,
                parent_id=parent_id,
                content=b"",
                app_properties=app_properties,
                description=None,
            )
            return self._remote(meta)

        return self._run("create_folder", work)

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
        def work() -> RemoteFile:
            meta = self._new(
                file_id=file_id,
                name=name,
                mime_type=mime_type,
                parent_id=parent_id,
                content=content,
                app_properties=app_properties,
                description=description,
            )
            return self._remote(meta)

        return self._run("create_file", work)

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
        def work() -> RemoteFile:
            meta = self._require(file_id)
            if self.store.effectively_trashed(meta) and content is not None:
                raise DriveNotFound("trashed")
            if name is not None:
                meta["name"] = name
            if mime_type is not None:
                meta["mime_type"] = mime_type
            if app_properties is not None:
                meta["app_properties"] = {**meta["app_properties"], **dict(app_properties)}
            if description is not None:
                meta["description"] = description
            if content is not None:
                self.store.write_revision(meta, self._tamper(content))
            else:
                self.store.save(meta)
            return self._remote(meta)

        return self._run("update_file", work)

    def get_file(self, file_id: str) -> RemoteFile:
        return self._run("get_file", lambda: self._remote(self._require(file_id)))

    def download(
        self,
        file_id: str,
        *,
        revision_id: str | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
    ) -> bytes:
        def work() -> bytes:
            meta = self._require(file_id)
            wanted = revision_id or str(meta["head_revision_id"])
            if wanted not in {r["id"] for r in meta["revisions"]}:
                raise DriveNotFound("revision not found")
            data = self.store.blob(meta, wanted)
            if len(data) > max_bytes:
                raise DriveTooLarge("too large")
            return data

        return self._run("download", work)

    def list_children(
        self, parent_id: str, *, page_token: str | None = None, page_size: int = 100
    ) -> tuple[list[RemoteFile], str | None]:
        def work() -> tuple[list[RemoteFile], str | None]:
            found = []
            for path in sorted(self.store.files.glob("*.json")):
                meta = json.loads(path.read_text(encoding="utf-8"))
                if parent_id in meta["parents"] and not self.store.effectively_trashed(meta):
                    found.append(meta)
            found.sort(key=lambda m: (m["name"], m["id"]))
            start = int(page_token) if page_token else 0
            page = found[start : start + page_size]
            nxt = str(start + page_size) if start + page_size < len(found) else None
            return [self._remote(m) for m in page], nxt

        return self._run("list_children", work)

    def find_by_property(
        self, key: str, value: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteFile], str | None]:
        def work() -> tuple[list[RemoteFile], str | None]:
            found = []
            for path in sorted(self.store.files.glob("*.json")):
                meta = json.loads(path.read_text(encoding="utf-8"))
                if meta["app_properties"].get(key) == value and not self.store.effectively_trashed(
                    meta
                ):
                    found.append(self._remote(meta))
            return found, None

        return self._run("find_by_property", work)

    def list_revisions(
        self, file_id: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteRevision], str | None]:
        def work() -> tuple[list[RemoteRevision], str | None]:
            meta = self._require(file_id)
            revisions = [
                RemoteRevision(
                    id=str(r["id"]),
                    modified_time=datetime.fromisoformat(r["modified_time"]),
                    size=int(r["size"]),
                )
                for r in meta["revisions"]
            ]
            return revisions, None

        return self._run("list_revisions", work)

    def trash_file(self, file_id: str) -> None:
        def work() -> None:
            meta = self._require(file_id)
            meta["trashed"] = True
            self.store.save(meta)

        self._run("trash_file", work)


def _raise(fault: str, options: Mapping[str, Any]) -> Exception:
    if fault == "TIMEOUT":
        return DriveTimeout("injected")
    if fault == "AUTH":
        return DriveAuthError("injected")
    if fault == "RATE_LIMIT":
        return DriveRateLimited(int(options.get("retry_after", 30)))
    if fault == "PERMISSION":
        return DrivePermissionError("forbidden")
    if fault == "QUOTA":
        return DriveQuotaExceeded("injected")
    return DriveNotFound("injected")

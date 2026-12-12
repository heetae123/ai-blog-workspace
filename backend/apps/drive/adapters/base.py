"""Drive adapter Protocol, value objects and adapter exceptions (MODULE_CONTRACTS 14.4)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

FOLDER_MIME = "application/vnd.google-apps.folder"
JSON_MIME = "application/json"
# Content above this size is sent with the resumable protocol (14.9, S3/S4 addition).
MULTIPART_LIMIT = 5 * 1024 * 1024
DEFAULT_MAX_BYTES = 8 * 1024 * 1024


class DriveError(Exception):
    """Base of every adapter exception. Carries no response body, token or file content."""


class DriveNotFound(DriveError):  # noqa: N818 - names fixed by the contract
    pass


class DriveAuthError(DriveError):
    pass


class DrivePermissionError(DriveError):
    def __init__(self, reason: str = "") -> None:
        super().__init__(reason)
        self.reason = reason


class DriveRateLimited(DriveError):
    def __init__(self, retry_after_seconds: int = 30) -> None:
        super().__init__(str(retry_after_seconds))
        self.retry_after_seconds = retry_after_seconds


class DriveQuotaExceeded(DriveError):
    pass


class DriveConflict(DriveError):
    """A file with that ID already exists (a create whose response was lost)."""


class DriveUnavailable(DriveError):
    pass


class DriveTimeout(DriveError):
    pass


class DriveTooLarge(DriveError):
    """The file is larger than the caller allows to download."""


@dataclass(frozen=True)
class RemoteFile:
    id: str
    name: str
    mime_type: str
    parents: tuple[str, ...]
    trashed: bool
    size: int | None
    sha256: str | None  # Drive's sha256Checksum (None when Drive gives none)
    md5: str | None
    head_revision_id: str | None
    modified_time: datetime
    app_properties: Mapping[str, str]
    web_view_link: str | None

    @property
    def fingerprint(self) -> str | None:
        """Change detector (14.7): sha256Checksum, else headRevisionId. Never modifiedTime."""
        return self.sha256 or self.head_revision_id


@dataclass(frozen=True)
class RemoteRevision:
    id: str
    modified_time: datetime
    size: int | None


@dataclass(frozen=True)
class DriveAccount:
    permission_id: str
    email: str


class DriveAdapter(Protocol):
    """Bound to one owner; the token comes from A10 ``get_access_token`` on every call."""

    def about(self) -> DriveAccount: ...

    def generate_ids(self, count: int) -> tuple[str, ...]: ...

    def create_folder(
        self,
        *,
        file_id: str,
        name: str,
        parent_id: str | None,
        app_properties: Mapping[str, str],
    ) -> RemoteFile: ...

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
    ) -> RemoteFile: ...

    def update_file(
        self,
        file_id: str,
        *,
        content: bytes | None = None,
        mime_type: str | None = None,
        name: str | None = None,
        app_properties: Mapping[str, str] | None = None,
        description: str | None = None,
    ) -> RemoteFile: ...

    def get_file(self, file_id: str) -> RemoteFile: ...

    def download(
        self,
        file_id: str,
        *,
        revision_id: str | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
    ) -> bytes: ...

    def list_children(
        self, parent_id: str, *, page_token: str | None = None, page_size: int = 100
    ) -> tuple[list[RemoteFile], str | None]: ...

    def list_revisions(
        self, file_id: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteRevision], str | None]: ...

    def trash_file(self, file_id: str) -> None: ...

    def find_by_property(
        self, key: str, value: str, *, page_token: str | None = None
    ) -> tuple[list[RemoteFile], str | None]:
        """Files of this app with ``appProperties[key] == value`` (extension of 14.4, used only
        by ``rebuild_posts_from_drive`` to find the root folder after the database was lost)."""
        ...

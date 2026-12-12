"""Content-addressed local storage under ``<AIBW_DATA_DIR>/assets`` (MODULE_CONTRACTS 15.2).

Paths are built only from server-made UUIDs and hex digests, never from user input.
"""

from __future__ import annotations

import contextlib
import os
import uuid
from pathlib import Path

from django.conf import settings


def root() -> Path:
    return Path(settings.AIBW_DATA_DIR) / "assets"


def tmp_dir() -> Path:
    path = root() / "tmp"
    path.mkdir(parents=True, exist_ok=True)
    return path


def new_tmp_path() -> Path:
    return tmp_dir() / f"{uuid.uuid4()}.part"


def blob_path(owner_id: uuid.UUID, sha256: str) -> Path:
    return root() / "blobs" / str(owner_id) / sha256[:2] / sha256


def exists(owner_id: uuid.UUID, sha256: str) -> bool:
    return blob_path(owner_id, sha256).is_file()


def place(tmp: Path, owner_id: uuid.UUID, sha256: str) -> Path:
    """Move a finished temporary file to its content address (same volume, atomic)."""
    final = blob_path(owner_id, sha256)
    final.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError):
        os.chmod(tmp, 0o600)
    os.replace(tmp, final)
    return final


def write_bytes(owner_id: uuid.UUID, sha256: str, content: bytes) -> Path:
    """Write recovered content (from Drive) to its content address."""
    tmp = new_tmp_path()
    tmp.write_bytes(content)
    return place(tmp, owner_id, sha256)


def remove_blob(owner_id: uuid.UUID, sha256: str) -> None:
    path = blob_path(owner_id, sha256)
    with contextlib.suppress(FileNotFoundError):
        path.unlink()
    for parent in (path.parent, path.parent.parent):
        with contextlib.suppress(OSError):  # not empty or already gone
            parent.rmdir()


def discard(tmp: Path | None) -> None:
    if tmp is not None:
        with contextlib.suppress(OSError):
            tmp.unlink()

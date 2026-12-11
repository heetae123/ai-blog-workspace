"""Root folder and per-post folders (14.1, 14.2).

Every folder and file ID is reserved (``generateIds``) and stored *before* the create call, so a
create whose response was lost is recognised on the next attempt (``DriveConflict``) instead of
leaving a duplicate. Folders are found only by those stored IDs, never by name.
"""

from __future__ import annotations

import uuid
from typing import Any

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.interfaces import connection_status
from apps.drive import errors
from apps.drive.adapters.base import (
    DriveAdapter,
    DriveConflict,
    DriveNotFound,
    RemoteFile,
)
from apps.drive.models import DrivePostFile, DriveRoot
from apps.posts import interfaces as posts

FOLDER_URL = "https://drive.google.com/drive/folders/{}"
DEFAULT_NAMES = {
    "PROD": "AI Blog Workspace",
    "STAGING": "AI Blog Workspace (STAGING)",
    "TEST": "AI Blog Workspace (TEST)",
}


class FolderGone(Exception):  # noqa: N818
    """A recorded folder is missing or in the trash (14.7, ``target=FOLDER``)."""

    def __init__(self, state: str, scope: str = "ROOT") -> None:
        super().__init__(state)
        self.state = state  # MISSING | TRASHED
        self.scope = scope  # ROOT (top-level folder) | POST (this post's folder)


def default_name() -> str:
    return DEFAULT_NAMES.get(settings.APP_ENV, DEFAULT_NAMES["PROD"])


def check_account(owner_id: uuid.UUID) -> None:
    """409 when the connected Google account or the environment differs from the folder's."""
    root = DriveRoot.objects.filter(owner_id=owner_id).first()
    if root is None:
        return
    if root.env != settings.APP_ENV:
        raise errors.account_mismatch()
    label = connection_status(owner_id, "GOOGLE_DRIVE").account_label or ""
    if root.account_label and label and label != root.account_label:
        raise errors.account_mismatch()


def ensure_usable(owner_id: uuid.UUID) -> None:
    """Connection CONNECTED (A10 409 otherwise) and account/environment unchanged; DB only."""
    posts.ensure_drive_connected(owner_id)
    check_account(owner_id)


def account_matches(root: DriveRoot, label: str | None) -> bool:
    return not (root.account_label and label and label != root.account_label)


def folder_state(root: DriveRoot | None, label: str | None) -> str:
    """``folder.state`` of DriveStatus from stored facts (no Drive call)."""
    if root is None or not root.folders_created:
        return "NOT_CREATED"
    if root.env != settings.APP_ENV or not account_matches(root, label):
        return "ACCOUNT_MISMATCH"
    return str(root.state)


def _props(kind: str, **extra: str) -> dict[str, str]:
    return {"aibw_kind": kind, "aibw_env": settings.APP_ENV, **extra}


def reserve_root(adapter: DriveAdapter, owner_id: uuid.UUID, name: str | None = None) -> DriveRoot:
    """The owner's DriveRoot row with reserved IDs (race-safe: a loser reuses the winner's IDs)."""
    root = DriveRoot.objects.filter(owner_id=owner_id).first()
    if root is not None:
        return root
    ids = adapter.generate_ids(3)
    account = adapter.about()
    label = connection_status(owner_id, "GOOGLE_DRIVE").account_label or account.email
    try:
        with transaction.atomic():
            return DriveRoot.objects.create(
                owner_id=owner_id,
                name=name or default_name(),
                env=settings.APP_ENV,
                root_folder_id=ids[0],
                posts_folder_id=ids[1],
                assets_folder_id=ids[2],
                permission_id=account.permission_id,
                account_label=label,
            )
    except IntegrityError:
        return DriveRoot.objects.get(owner_id=owner_id)


def _create_folder(
    adapter: DriveAdapter,
    *,
    file_id: str,
    name: str,
    parent_id: str | None,
    kind: str,
    **extra: str,
) -> RemoteFile:
    try:
        return adapter.create_folder(
            file_id=file_id, name=name, parent_id=parent_id, app_properties=_props(kind, **extra)
        )
    except DriveConflict:  # an earlier attempt created it and the response was lost
        return adapter.get_file(file_id)
    except DriveNotFound as exc:
        raise FolderGone("MISSING", "POST" if kind == "versions" else "ROOT") from exc


def create_root_folders(adapter: DriveAdapter, root: DriveRoot) -> DriveRoot:
    """Create root, ``posts`` and ``assets`` folders (idempotent) and mark the row created."""
    if root.folders_created:
        return root
    _create_folder(
        adapter, file_id=root.root_folder_id, name=root.name, parent_id=None, kind="root"
    )
    _create_folder(
        adapter,
        file_id=root.posts_folder_id,
        name="posts",
        parent_id=root.root_folder_id,
        kind="posts",
    )
    _create_folder(
        adapter,
        file_id=root.assets_folder_id,
        name="assets",
        parent_id=root.root_folder_id,
        kind="assets",
    )
    now = timezone.now()
    DriveRoot.objects.filter(pk=root.pk).update(
        folders_created=True, state=DriveRoot.State.OK, last_checked_at=now, updated_at=now
    )
    root.refresh_from_db()
    return root


def ensure_root(adapter: DriveAdapter, owner_id: uuid.UUID) -> DriveRoot:
    root = reserve_root(adapter, owner_id)
    if not root.folders_created:
        root = create_root_folders(adapter, root)
    return root


def live_root_state(adapter: DriveAdapter, root: DriveRoot) -> str:
    """Ask Drive for the root folder: OK | MISSING | TRASHED (stored on the row)."""
    try:
        remote = adapter.get_file(root.root_folder_id)
        state = "TRASHED" if remote.trashed else "OK"
    except DriveNotFound:
        state = "MISSING"
    now = timezone.now()
    DriveRoot.objects.filter(pk=root.pk).update(state=state, last_checked_at=now, updated_at=now)
    root.state = state
    return state


def recreate_root(adapter: DriveAdapter, owner_id: uuid.UUID, name: str | None = None) -> DriveRoot:
    """New root with new IDs after the old one was lost or trashed. Post file records forget
    their (now unreachable) IDs, so the next sync re-uploads; preserved-version rows stay and
    report ``A05_ORIGINAL_MISSING`` when read (the truth)."""
    root = DriveRoot.objects.get(owner_id=owner_id)
    ids = adapter.generate_ids(3)
    now = timezone.now()
    with transaction.atomic():
        DriveRoot.objects.filter(pk=root.pk).update(
            name=name or root.name,
            root_folder_id=ids[0],
            posts_folder_id=ids[1],
            assets_folder_id=ids[2],
            folders_created=False,
            state=DriveRoot.State.OK,
            updated_at=now,
        )
        DrivePostFile.objects.filter(owner_id=owner_id).update(
            post_folder_id=None,
            versions_folder_id=None,
            file_id=None,
            folders_created=False,
            file_created=False,
            file_sha256="",
            fingerprint="",
            head_revision_id="",
            remote_modified_at=None,
            updated_at=now,
        )
    root.refresh_from_db()
    return create_root_folders(adapter, root)


def post_file(owner_id: uuid.UUID, post_id: uuid.UUID) -> DrivePostFile:
    pf, _ = DrivePostFile.objects.get_or_create(post_id=post_id, defaults={"owner_id": owner_id})
    return pf


def ensure_post_folders(
    adapter: DriveAdapter, owner_id: uuid.UUID, pf: DrivePostFile
) -> DrivePostFile:
    """Make sure ``posts/<post_uuid>/`` and its ``versions/`` folder exist. ``FolderGone`` when
    the root (or the recorded post folder) was removed in Drive."""
    root = ensure_root(adapter, owner_id)
    if pf.folders_created:
        return pf
    state = live_root_state(adapter, root)
    if state != "OK":
        raise FolderGone(state)
    if not (pf.post_folder_id and pf.versions_folder_id and pf.file_id):
        ids = adapter.generate_ids(3)
        # Only fill the gaps: a concurrent run may already have reserved some of them.
        DrivePostFile.objects.filter(pk=pf.pk, post_folder_id__isnull=True).update(
            post_folder_id=ids[0], versions_folder_id=ids[1], file_id=ids[2]
        )
        pf.refresh_from_db()
    assert pf.post_folder_id and pf.versions_folder_id
    _create_folder(
        adapter,
        file_id=pf.post_folder_id,
        name=str(pf.post_id),
        parent_id=root.posts_folder_id,
        kind="post_folder",
        aibw_post_id=str(pf.post_id),
    )
    _create_folder(
        adapter,
        file_id=pf.versions_folder_id,
        name="versions",
        parent_id=pf.post_folder_id,
        kind="versions",
        aibw_post_id=str(pf.post_id),
    )
    DrivePostFile.objects.filter(pk=pf.pk).update(folders_created=True, updated_at=timezone.now())
    pf.refresh_from_db()
    return pf


def diagnose_missing(
    adapter: DriveAdapter, owner_id: uuid.UUID, pf: DrivePostFile
) -> FolderGone | None:
    """After a recorded file went missing: which recorded folder is gone? Returns the
    ``FolderGone`` for the first missing/trashed folder, or None when the folders are fine."""
    root = DriveRoot.objects.filter(owner_id=owner_id).first()
    if root is not None:
        state = live_root_state(adapter, root)
        if state != "OK":
            return FolderGone(state, "ROOT")
    if pf.post_folder_id:
        try:
            remote = adapter.get_file(pf.post_folder_id)
        except DriveNotFound:
            return FolderGone("MISSING", "POST")
        if remote.trashed:
            return FolderGone("TRASHED", "POST")
    return None


def recreate_post_folders(
    adapter: DriveAdapter, owner_id: uuid.UUID, pf: DrivePostFile
) -> DrivePostFile:
    """The post's folder is gone but the root is fine: new IDs for the post folder, its
    ``versions`` folder and the original file, then create the folders again."""
    DrivePostFile.objects.filter(pk=pf.pk).update(
        post_folder_id=None,
        versions_folder_id=None,
        file_id=None,
        folders_created=False,
        file_created=False,
        file_sha256="",
        fingerprint="",
        head_revision_id="",
        remote_modified_at=None,
        updated_at=timezone.now(),
    )
    pf.refresh_from_db()
    return ensure_post_folders(adapter, owner_id, pf)


def folder_web_url(root: DriveRoot | None) -> str | None:
    if root is None or not root.folders_created:
        return None
    return FOLDER_URL.format(root.root_folder_id)


def root_details(root: DriveRoot | None) -> dict[str, Any]:
    return {
        "id": root.root_folder_id if root and root.folders_created else None,
        "name": root.name if root and root.folders_created else None,
        "web_url": folder_web_url(root),
    }

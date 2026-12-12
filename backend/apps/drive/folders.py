"""``PUT /storage/drive/folder`` (14.1): create the app's root folder or rename it."""

from __future__ import annotations

import uuid

from django.utils import timezone

from apps.accounts.interfaces import report_connection_result
from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import DriveError
from apps.drive.dto import DriveStatusView
from apps.drive.models import DriveRoot
from apps.drive.status import drive_status


def put_folder(owner_id: uuid.UUID, name: str, recreate: bool) -> DriveStatusView:
    roots.ensure_usable(owner_id)  # 409 A10_CONNECTION_* / A05_DRIVE_ACCOUNT_MISMATCH
    adapter = get_adapter(owner_id)
    try:
        root = DriveRoot.objects.filter(owner_id=owner_id).first()
        if root is None or not root.folders_created:
            if recreate:
                raise errors.folder_unavailable("NOT_CREATED")
            root = roots.reserve_root(adapter, owner_id, name)
            if root.name != name:
                DriveRoot.objects.filter(pk=root.pk).update(name=name, updated_at=timezone.now())
                root.name = name
            roots.create_root_folders(adapter, root)
        else:
            state = roots.live_root_state(adapter, root)
            if state == "OK":
                if recreate:
                    raise errors.folder_unavailable("OK")
                if root.name != name:
                    adapter.update_file(root.root_folder_id, name=name)
                    DriveRoot.objects.filter(pk=root.pk).update(
                        name=name, updated_at=timezone.now()
                    )
            else:
                if not recreate:
                    raise errors.folder_unavailable(state)
                roots.recreate_root(adapter, owner_id, name)
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    except roots.FolderGone as gone:
        raise errors.folder_unavailable(gone.state) from gone
    report_connection_result(owner_id, "GOOGLE_DRIVE", "OK")
    return drive_status(owner_id)

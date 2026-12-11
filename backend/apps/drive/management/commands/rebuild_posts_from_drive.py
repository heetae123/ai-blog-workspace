"""``python manage.py rebuild_posts_from_drive --email <email>`` (13.4, 14.2 recovery).

After the database was lost: find the app's root folder in Drive, read every
``posts/<uuid>/document.json`` (and the preserved versions) and rebuild the post records through
A03's ``restore_from_original``. Posts that already exist are left alone. Drive is only read.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import UTC, datetime
from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.accounts.interfaces import connection_status
from apps.drive import roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import DriveAdapter, RemoteFile
from apps.drive.models import DrivePostFile, DriveRoot, DriveVersion
from apps.drive.original import parse_original
from apps.posts import interfaces as posts
from apps.posts.interfaces import ExternalRef
from shared.errors import AppError


def _children(adapter: DriveAdapter, parent_id: str) -> list[RemoteFile]:
    found: list[RemoteFile] = []
    token: str | None = None
    while True:
        page, token = adapter.list_children(parent_id, page_token=token)
        found.extend(page)
        if token is None:
            return found


class Command(BaseCommand):
    help = "Rebuild post records from the originals in the owner's Google Drive."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--email", required=True)
        parser.add_argument("--root-id", default=None, help="Drive ID of the root folder.")

    def handle(self, *args: Any, **options: Any) -> None:
        user = get_user_model().objects.filter(email=str(options["email"]).lower()).first()
        if user is None:
            raise CommandError("No such user.")
        owner = uuid.UUID(str(user.pk))
        adapter = get_adapter(owner)
        root = self._root(adapter, owner, options["root_id"])
        restored = skipped = failed = versions = 0
        posts_folder = next(
            (
                c
                for c in _children(adapter, root.root_folder_id)
                if c.app_properties.get("aibw_kind") == "posts"
            ),
            None,
        )
        if posts_folder is None:
            raise CommandError("The root folder has no posts folder.")
        for folder in _children(adapter, root.posts_folder_id):
            try:
                outcome = self._post(adapter, owner, folder)
            except (AppError, ValueError) as exc:
                failed += 1
                self.stderr.write(f"{folder.name}: {getattr(exc, 'code', 'ERROR')}")
                continue
            restored += outcome[0]
            skipped += outcome[1]
            versions += outcome[2]
        self.stdout.write(
            f"rebuild_posts_from_drive: restored={restored} skipped={skipped} "
            f"versions={versions} failed={failed}"
        )

    def _root(self, adapter: DriveAdapter, owner: uuid.UUID, root_id: str | None) -> DriveRoot:
        existing = DriveRoot.objects.filter(owner_id=owner).first()
        if existing is not None:
            return existing
        candidates, _ = adapter.find_by_property("aibw_kind", "root")
        candidates = [c for c in candidates if c.app_properties.get("aibw_env") == settings.APP_ENV]
        if root_id:
            candidates = [c for c in candidates if c.id == root_id]
        if len(candidates) != 1:
            raise CommandError(
                f"Found {len(candidates)} root folders; pass --root-id to choose one."
            )
        root_file = candidates[0]
        children = _children(adapter, root_file.id)
        by_kind = {c.app_properties.get("aibw_kind"): c for c in children}
        if "posts" not in by_kind or "assets" not in by_kind:
            raise CommandError("The root folder lacks its posts or assets folder.")
        account = adapter.about()
        return DriveRoot.objects.create(
            owner_id=owner,
            name=root_file.name,
            env=settings.APP_ENV,
            root_folder_id=root_file.id,
            posts_folder_id=by_kind["posts"].id,
            assets_folder_id=by_kind["assets"].id,
            folders_created=True,
            permission_id=account.permission_id,
            account_label=connection_status(owner, "GOOGLE_DRIVE").account_label or account.email,
        )

    def _post(
        self, adapter: DriveAdapter, owner: uuid.UUID, folder: RemoteFile
    ) -> tuple[int, int, int]:
        children = _children(adapter, folder.id)
        document = next(
            (c for c in children if c.app_properties.get("aibw_kind") == "post_original"), None
        )
        versions_folder = next(
            (c for c in children if c.app_properties.get("aibw_kind") == "versions"), None
        )
        if document is None:
            raise ValueError("no original")
        data = adapter.download(document.id)
        parsed = parse_original(data)
        sha = hashlib.sha256(data).hexdigest()
        now = datetime.now(UTC)
        summary = posts.restore_from_original(owner, parsed.raw, ExternalRef(document.id, sha, now))
        if summary is None:
            return 0, 1, 0
        pf = roots.post_file(owner, parsed.post_id)
        DrivePostFile.objects.filter(pk=pf.pk).update(
            post_folder_id=folder.id,
            versions_folder_id=versions_folder.id if versions_folder else None,
            file_id=document.id,
            folders_created=versions_folder is not None,
            file_created=True,
            file_sha256=sha,
            fingerprint=document.fingerprint or "",
            head_revision_id=document.head_revision_id or "",
            remote_modified_at=document.modified_time,
            synced_revision=parsed.revision,
            content_hash=parsed.content_hash,
            verified_at=now,
            sync_state="SYNCED",
        )
        restored_versions = 0
        for version in _children(adapter, versions_folder.id) if versions_folder else []:
            props = version.app_properties
            if props.get("aibw_kind") != "post_version":
                continue
            labels = [x for x in str(props.get("aibw_labels", "IMPORTANT")).split(",") if x]
            title = parse_original(adapter.download(version.id), verify_hash=False).title
            _, created = DriveVersion.objects.get_or_create(
                post_id=parsed.post_id,
                revision=int(props.get("aibw_revision", "0")),
                defaults={
                    "owner_id": owner,
                    "file_id": version.id,
                    "file_sha256": props.get("aibw_file_sha256", ""),
                    "content_hash": props.get("aibw_content_hash", ""),
                    "labels": labels or ["IMPORTANT"],
                    "title": title[:250],
                    "size_bytes": version.size or 0,
                },
            )
            restored_versions += 1 if created else 0
        return 1, 0, restored_versions

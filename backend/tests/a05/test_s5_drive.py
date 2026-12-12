"""A05 S5 additions (MODULE_CONTRACTS 19.7): ``trash_post_files`` details, ``forget_post_files``,
``post_drive_files`` and the ``fake_drive_fault`` command."""

from __future__ import annotations

import uuid
from io import StringIO
from typing import Any

import pytest
from django.core.management import CommandError, call_command

from apps.drive import interfaces as drive
from apps.drive.adapters import fake_drive
from apps.drive.models import DriveJobIntent, DrivePostFile, DriveVersion
from shared.errors import AppError
from tests.a03.helpers import Api
from tests.a05.helpers import API, pf_of, run_jobs, synced_post


def _version(connected: Api, post: dict[str, Any]) -> None:
    resp = connected.post(
        f"{API}/posts/{post['id']}/versions",
        {"revision": post["revision"], "note": "중요", "idempotency_key": str(uuid.uuid4())},
    )
    assert resp.status_code == 202, resp.content
    run_jobs()


def test_a05_s5_post_drive_files_reports_mapping_and_version_count(
    connected: Api, user: Any
) -> None:
    post = synced_post(connected, "상태 글", "본문")
    pid = uuid.UUID(post["id"])
    first = drive.post_drive_files(user.pk, pid)
    assert first.present is True and first.version_count == 0
    _version(connected, {**post, "revision": 1})
    assert drive.post_drive_files(user.pk, pid).version_count == 1
    assert drive.post_drive_files(user.pk, uuid.uuid4()) == drive.PostDriveFiles(False, 0)


def test_a05_s5_post_drive_files_is_owner_scoped(
    connected: Api, user: Any, other_user: Any
) -> None:
    post = synced_post(connected, "남의 눈", "본문")
    seen = drive.post_drive_files(other_user.pk, uuid.UUID(post["id"]))
    assert seen.present is False and seen.version_count == 0


def test_a05_s5_trash_post_files_trashes_the_folder_and_clears_every_row(
    connected: Api, user: Any
) -> None:
    post = synced_post(connected, "삭제 대상", "본문")
    keep = synced_post(connected, "남길 글", "본문")
    _version(connected, {**post, "revision": 1})
    pid = uuid.UUID(post["id"])
    folder = pf_of(post["id"]).post_folder_id or ""
    assert DriveJobIntent.objects.filter(post_id=pid).exists()
    drive.trash_post_files(owner_id=user.pk, post_id=pid)
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is True
    assert not DrivePostFile.objects.filter(post_id=pid).exists()
    assert not DriveVersion.objects.filter(post_id=pid).exists()
    assert not DriveJobIntent.objects.filter(post_id=pid).exists()
    assert DrivePostFile.objects.filter(post_id=keep["id"]).exists()  # another post is untouched
    drive.trash_post_files(owner_id=user.pk, post_id=pid)  # nothing left: no-op


def test_a05_s5_trash_post_files_treats_missing_or_trashed_folders_as_done(
    connected: Api, user: Any
) -> None:
    gone, trashed = (
        synced_post(connected, "사라짐", "본문"),
        synced_post(connected, "휴지통", "본문"),
    )
    fake_drive.external_delete(user.pk, pf_of(gone["id"]).post_folder_id or "")
    fake_drive.external_trash(user.pk, pf_of(trashed["id"]).post_folder_id or "")
    for post in (gone, trashed):
        drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))
        assert not DrivePostFile.objects.filter(post_id=post["id"]).exists()


def test_a05_s5_trash_post_files_keeps_rows_when_drive_fails_and_can_be_repeated(
    connected: Api, user: Any
) -> None:
    post = synced_post(connected, "실패 글", "본문")
    pid = uuid.UUID(post["id"])
    fake_drive.inject_fault(user.pk, "trash_file", "PERMISSION")
    with pytest.raises(AppError) as caught:
        drive.trash_post_files(owner_id=user.pk, post_id=pid)
    assert caught.value.code == "A05_DRIVE_PERMISSION_DENIED"
    assert DrivePostFile.objects.filter(post_id=pid).exists()  # still there to retry
    drive.trash_post_files(owner_id=user.pk, post_id=pid)
    assert not DrivePostFile.objects.filter(post_id=pid).exists()


def test_a05_s5_trash_post_files_without_connection_raises_and_keeps_rows(
    connected: Api, user: Any
) -> None:
    post = synced_post(connected, "끊김 글", "본문")
    assert connected.delete(f"{API}/auth/connections/google_drive").status_code == 204
    with pytest.raises(AppError) as caught:
        drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))
    assert caught.value.code == "A10_CONNECTION_NOT_CONNECTED"
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()


def test_a05_s5_forget_post_files_deletes_rows_only(connected: Api, user: Any) -> None:
    post = synced_post(connected, "잊을 글", "본문")
    _version(connected, {**post, "revision": 1})
    pid = uuid.UUID(post["id"])
    folder = pf_of(post["id"]).post_folder_id or ""
    removed = drive.forget_post_files(owner_id=user.pk, post_id=pid)
    assert removed >= 3  # file mapping, one version, the intent rows
    assert not DrivePostFile.objects.filter(post_id=pid).exists()
    assert not DriveVersion.objects.filter(post_id=pid).exists()
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is False  # Drive untouched
    assert drive.forget_post_files(owner_id=user.pk, post_id=pid) == 0


def test_a05_s5_forget_post_files_is_owner_scoped(
    connected: Api, user: Any, other_user: Any
) -> None:
    post = synced_post(connected, "내 글", "본문")
    assert drive.forget_post_files(owner_id=other_user.pk, post_id=uuid.UUID(post["id"])) == 0
    assert DrivePostFile.objects.filter(post_id=post["id"]).exists()


def test_a05_s5_fake_drive_fault_command_injects_and_clears(
    connected: Api, user: Any, settings: Any
) -> None:
    out = StringIO()
    call_command(
        "fake_drive_fault",
        "--user",
        user.email,
        "--op",
        "trash_file",
        "--error",
        "TIMEOUT",
        "--times",
        "2",
        stdout=out,
    )
    assert "injected TIMEOUT x2 into trash_file" in out.getvalue()
    post = synced_post(connected, "명령 글", "본문")
    with pytest.raises(AppError) as caught:
        drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))
    assert caught.value.code == "A05_DRIVE_API_TIMEOUT" and caught.value.retryable is True
    call_command("fake_drive_fault", "--user", str(user.pk), "--clear", stdout=out)
    assert "cleared" in out.getvalue()
    drive.trash_post_files(owner_id=user.pk, post_id=uuid.UUID(post["id"]))


def test_a05_s5_fake_drive_fault_command_is_test_only_and_validates(
    user: Any, settings: Any
) -> None:
    with pytest.raises(CommandError):
        call_command("fake_drive_fault", "--user", "nobody@example.com", "--error", "TIMEOUT")
    with pytest.raises(CommandError):
        call_command("fake_drive_fault", "--user", user.email)  # no --error
    settings.AIBW_EXTERNAL_MODE = "real"
    with pytest.raises(CommandError, match="only runs"):
        call_command("fake_drive_fault", "--user", user.email, "--error", "TIMEOUT")
    settings.AIBW_EXTERNAL_MODE = "fake"
    settings.APP_ENV = "DEV"
    with pytest.raises(CommandError, match="only runs"):
        call_command("fake_drive_fault", "--user", user.email, "--error", "TIMEOUT")

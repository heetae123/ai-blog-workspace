"""A06-R03: the ASSET_UPLOAD job, the scheduler, retries, lost responses and recovery (15.3).
Everything runs through the real A09 worker loop and the A05 fake Drive adapter."""

from __future__ import annotations

import io
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

from django.core.management import call_command
from django.utils import timezone

from apps.assets import interfaces as assets
from apps.assets import scheduler
from apps.assets.models import Asset
from apps.drive.adapters import fake_drive
from apps.jobs import interfaces as jobs
from apps.jobs.models import Job
from tests.a03.helpers import Api
from tests.a05.helpers import connect_drive, force_due, later, run_jobs
from tests.a06.helpers import API, get_asset, pdf, png, put_asset
from tests.helpers import assert_matches


def jobs_for(asset_id: str) -> list[Job]:
    return list(Job.objects.filter(kind="ASSET_UPLOAD", asset_id=asset_id).order_by("created_at"))


def blob_of(asset_id: str, tmp_path: Path) -> Path:
    row = Asset.objects.get(pk=asset_id)
    return tmp_path / "assets" / "blobs" / str(row.owner_id) / row.sha256[:2] / row.sha256


def test_a06_r03_registration_with_a09(user: Any) -> None:
    """15.3: ASSET_UPLOAD is registered as an internal, non-superseding kind (5 attempts) with the
    per-asset concurrency key; the A03 sink is installed; repeated ready() is harmless."""
    from django.apps import apps as django_apps

    from apps.assets.usage import SINK
    from apps.posts import registry

    reg = jobs.get_registration("ASSET_UPLOAD")
    assert reg is not None
    assert (reg.client_requestable, reg.supersede_pending, reg.max_attempts) == (False, False, 5)
    assert reg.validate is not None and reg.concurrency_key is not None
    asset_id = uuid.uuid4()
    request = jobs.JobRequestData(
        kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=asset_id
    )
    assert reg.concurrency_key(request) == f"asset:{asset_id}"
    assert registry.asset_sink() is SINK
    django_apps.get_app_config("assets").ready()
    assert registry.asset_sink() is SINK


def test_a06_r03_upload_while_connected_files_the_job_at_once(connected: Api, user: Any) -> None:
    """15.3: POST /assets with Drive CONNECTED files ASSET_UPLOAD in the same request; the worker
    makes the verified Drive copy and the asset becomes READY."""
    asset = put_asset(connected, "논문.pdf", pdf())
    assert asset["state"] == "PENDING" and asset["job_id"]
    [job] = jobs_for(asset["id"])
    assert str(job.id) == asset["job_id"] and job.state == "PENDING"
    assert job.dedupe_key == f"ASSET_UPLOAD:{asset['id']}"
    run_jobs()
    ready = get_asset(connected, asset["id"])
    assert ready["state"] == "READY" and ready["job_id"] == asset["job_id"]
    job.refresh_from_db()
    assert job.state == "SUCCESS"
    row = Asset.objects.get(pk=asset["id"])
    assert row.drive_file_id and row.drive_file_sha256 == row.sha256 and row.drive_verified_at
    assert fake_drive.file_ids(user.pk, kind="asset") == [row.drive_file_id]
    assert fake_drive.read_content(user.pk, row.drive_file_id) == pdf()
    meta = fake_drive.get_meta(user.pk, row.drive_file_id) or {}
    assert meta["name"] == "논문.pdf" and meta["mime_type"] == "application/pdf"
    again = put_asset(connected, "논문.pdf", pdf())  # identical bytes: the same asset, no new job
    assert again["id"] == asset["id"] and len(jobs_for(asset["id"])) == 1


def test_a06_r03_pending_upload_survives_until_drive_is_connected(api: Api, user: Any) -> None:
    """15.3: uploaded without a connection: usable at once (download works), no job; after the
    connection exists the scheduler pass files the job (auto-resume), and the worker finishes it."""
    asset = put_asset(api, "a.png", png())
    assert asset["state"] == "PENDING" and asset["job_id"] is None
    assert jobs_for(asset["id"]) == []
    assert api.get(f"{API}/assets/{asset['id']}/download").status_code == 200
    assert assets.enqueue_due_uploads() == 0  # still not connected: nothing happens
    connect_drive(api)
    assert assets.enqueue_due_uploads() == 1
    assert assets.enqueue_due_uploads() == 0  # one active job per asset (dedupe)
    [job] = jobs_for(asset["id"])
    assert get_asset(api, asset["id"])["job_id"] == str(job.id)
    run_jobs()
    assert get_asset(api, asset["id"])["state"] == "READY"
    assert assets.enqueue_due_uploads(later(3600)) == 0  # READY assets are never filed again


def test_a06_r03_scheduler_command_once(api: Api) -> None:
    """15.3: `manage.py run_asset_scheduler --once` is the production entry point."""
    asset = put_asset(api, "a.png", png())
    connect_drive(api)
    out = io.StringIO()
    call_command("run_asset_scheduler", "--once", stdout=out)
    assert "1 job(s) enqueued" in out.getvalue()
    assert len(jobs_for(asset["id"])) == 1
    run_jobs()
    assert get_asset(api, asset["id"])["state"] == "READY"
    out = io.StringIO()
    call_command("run_asset_scheduler", "--once", stdout=out)
    assert "0 job(s) enqueued" in out.getvalue()


def test_a06_r03_scheduler_beats_through_a09(monkeypatch: Any, api: Api) -> None:
    """19.7: run_scheduler calls A09's beat('asset_scheduler', instance) and writes a real
    heartbeat row; a failing heartbeat never stops the scheduler."""
    scheduler.run_scheduler(once=True)
    assert [h.process for h in jobs.list_heartbeats()] == ["asset_scheduler"]
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(jobs, "beat", lambda process, instance: calls.append((process, instance)))
    scheduler.run_scheduler(once=True)
    assert [c[0] for c in calls] == ["asset_scheduler"] and ":" in calls[0][1]

    def broken(process: str, instance: str) -> None:
        raise RuntimeError("db down")

    monkeypatch.setattr(jobs, "beat", broken)
    scheduler.run_scheduler(once=True)  # a failing heartbeat never stops the scheduler


def test_a06_r03_failure_then_automatic_retry_rules(connected: Api, user: Any) -> None:
    """15.3: a job that fails for good leaves the asset FAILED; the scheduler retries it only after
    10 minutes and at most 3 times (upload_auto_attempts), and the file stays usable."""
    asset = put_asset(connected, "a.png", png())
    fake_drive.inject_fault(user.pk, "*", "AUTH")
    run_jobs()
    failed = get_asset(connected, asset["id"])
    assert failed["state"] == "FAILED"
    [job] = jobs_for(asset["id"])
    assert job.state == "FAILED"
    assert connected.get(f"{API}/assets/{asset['id']}/download").status_code == 200  # still usable
    connect_drive(connected)  # the user reconnects
    assert assets.enqueue_due_uploads(later(60)) == 0  # not before 10 minutes
    for attempt in (1, 2, 3):
        connect_drive(connected)  # the failed attempt marked the connection as needing re-auth
        moment = later(601 * attempt + 3600 * attempt)
        assert assets.enqueue_due_uploads(moment) == 1, attempt
        row = Asset.objects.get(pk=asset["id"])
        assert row.upload_auto_attempts == attempt and row.state == "PENDING"
        fake_drive.inject_fault(user.pk, "*", "AUTH")
        run_jobs()
        assert Asset.objects.get(pk=asset["id"]).state == "FAILED"
    assert assets.enqueue_due_uploads(later(10**6)) == 0  # three automatic attempts are the limit
    # a manual retry through A09 is still possible and succeeds once Drive works
    connect_drive(connected)
    last = jobs_for(asset["id"])[-1]
    jobs.retry(last.id, actor_id=user.pk)
    run_jobs()
    done = get_asset(connected, asset["id"])
    assert done["state"] == "READY"
    assert Asset.objects.get(pk=asset["id"]).upload_auto_attempts == 0


def test_a06_r03_retryable_error_keeps_the_asset_pending_until_it_works(
    connected: Api, user: Any
) -> None:
    """15.3: a retryable Drive error (rate limit) ends in RETRYING with the asset still PENDING;
    the next attempt succeeds."""
    asset = put_asset(connected, "a.png", png())
    fake_drive.inject_fault(user.pk, "*", "RATE_LIMIT")
    run_jobs()
    [job] = jobs_for(asset["id"])
    assert job.state == "RETRYING"
    assert get_asset(connected, asset["id"])["state"] == "PENDING"
    force_due(job)
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"


def test_a06_r03_lost_response_does_not_duplicate_the_drive_file(connected: Api, user: Any) -> None:
    """15.3: Drive applied the upload but the answer was lost: the retry finds the same reserved
    file (A05) and ends with exactly one Drive file."""
    asset = put_asset(connected, "a.pdf", pdf())
    fake_drive.inject_fault(user.pk, "create_file", "LOST_RESPONSE")
    run_jobs()
    [job] = jobs_for(asset["id"])
    assert job.state == "RETRYING" and get_asset(connected, asset["id"])["state"] == "PENDING"
    force_due(job)
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"
    assert len(fake_drive.file_ids(user.pk, kind="asset")) == 1
    row = Asset.objects.get(pk=asset["id"])
    assert fake_drive.read_content(user.pk, row.drive_file_id or "") == pdf()


def test_a06_r03_corrupt_drive_write_is_detected_and_retried(connected: Api, user: Any) -> None:
    asset = put_asset(connected, "a.png", png())
    fake_drive.inject_fault(user.pk, "create_file", "CORRUPT_WRITE")
    run_jobs()
    [job] = jobs_for(asset["id"])
    assert job.state == "RETRYING" and get_asset(connected, asset["id"])["state"] == "PENDING"
    force_due(job)
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"
    row = Asset.objects.get(pk=asset["id"])
    assert fake_drive.read_content(user.pk, row.drive_file_id or "") == png()


def test_a06_r03_missing_or_changed_local_file_fails_with_a_blob_code(
    connected: Api, user: Any, tmp_path: Path
) -> None:
    """15.3: load_blob: a missing or altered local file is A06_BLOB_MISMATCH and the asset FAILED;
    nothing reaches Drive."""
    lost = put_asset(connected, "a.png", png(2, 2))
    altered = put_asset(connected, "b.png", png(3, 3))
    blob_of(lost["id"], tmp_path).unlink()
    blob_of(altered["id"], tmp_path).write_bytes(png(3, 3) + b"corrupt")
    run_jobs()
    for asset in (lost, altered):
        assert get_asset(connected, asset["id"])["state"] == "FAILED"
        [job] = jobs_for(asset["id"])
        assert job.state == "FAILED" and (job.error or {}).get("code") == "A06_BLOB_MISMATCH"
    assert fake_drive.file_ids(user.pk, kind="asset") == []


def test_a06_r03_permission_denied_asks_for_a_review(connected: Api, user: Any) -> None:
    """15.3: a 403 from Drive: REVIEW_REQUIRED(PERMISSION_CHANGED, RETRY) with the review details;
    the asset becomes REVIEW_REQUIRED; resolving with RETRY uploads it."""
    asset = put_asset(connected, "a.png", png())
    fake_drive.inject_fault(user.pk, "*", "PERMISSION")
    run_jobs()
    shown = get_asset(connected, asset["id"])
    assert shown["state"] == "REVIEW_REQUIRED"
    body = assert_matches(connected.get(f"{API}/jobs/{shown['job_id']}"), "Job.json")
    assert body["state"] == "REVIEW_REQUIRED" and body["review"]["reason"] == "PERMISSION_CHANGED"
    assert body["review"]["options"] == ["RETRY", "ABORT"]
    assert body["review"]["details"] == {
        "asset_id": asset["id"],
        "title": asset["title"],
        "size": asset["size"],
        "hash": asset["hash"],
    }
    assert (
        assets.enqueue_due_uploads(later(10**6)) == 0
    )  # a review is for the user, not the scheduler
    resolved = connected.post(
        f"{API}/jobs/{shown['job_id']}/resolve",
        {
            "decision": "RETRY",
            "review_token": body["review"]["token"],
            "idempotency_key": str(uuid.uuid4()),
        },
    )
    assert resolved.status_code == 202, resolved.content
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"


def test_a06_r03_cancelled_upload_returns_to_pending_and_is_filed_again(
    connected: Api, user: Any
) -> None:
    asset = put_asset(connected, "a.png", png())
    [job] = jobs_for(asset["id"])
    cancelled = jobs.cancel(job.id, actor_id=user.pk)
    assert cancelled.state == "CANCELLED"
    assert get_asset(connected, asset["id"])["state"] == "PENDING"
    assert assets.enqueue_due_uploads(later(61)) == 1  # no active job: a new one is filed
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"
    assert len(jobs_for(asset["id"])) == 2


def test_a06_r03_trashed_and_foreign_assets_are_not_filed(
    api: Api, other_api: Api, user: Any, other_user: Any
) -> None:
    """15.3: the scheduler skips trashed assets and owners without a connection, per owner."""
    mine = put_asset(api, "a.png", png(2, 2))
    trashed = put_asset(api, "b.png", png(3, 3))
    theirs = put_asset(other_api, "c.png", png(4, 4))
    api.delete(f"{API}/assets/{trashed['id']}")
    connect_drive(api)  # only the first user is connected
    assert assets.enqueue_due_uploads() == 1
    assert len(jobs_for(mine["id"])) == 1
    assert jobs_for(trashed["id"]) == [] and jobs_for(theirs["id"]) == []
    run_jobs()
    states = {a.pk: a.state for a in Asset.objects.all()}
    assert states[uuid.UUID(mine["id"])] == "READY" and states[uuid.UUID(theirs["id"])] == "PENDING"


def test_a06_r03_validate_rejects_bad_intake(connected: Api, user: Any, other_user: Any) -> None:
    """15.3: the intake check: own asset only, not READY, Drive connected (A10 code otherwise)."""
    asset = put_asset(connected, "a.png", png())
    run_jobs()
    request = jobs.JobRequestData(
        kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=uuid.UUID(asset["id"])
    )
    from shared.errors import AppError

    for owner, code in ((other_user.pk, "NOT_FOUND"), (user.pk, "VALIDATION_FAILED")):
        try:
            jobs.enqueue(request, owner_id=owner, origin="internal")
        except AppError as exc:
            assert exc.code == code
        else:
            raise AssertionError("expected the intake check to refuse")
    Asset.objects.filter(pk=asset["id"]).update(state="PENDING")
    connected.delete(f"{API}/auth/connections/google_drive")
    try:
        jobs.enqueue(
            jobs.JobRequestData(
                kind="ASSET_UPLOAD", idempotency_key=uuid.uuid4(), asset_id=uuid.UUID(asset["id"])
            ),
            owner_id=user.pk,
            origin="internal",
        )
    except AppError as exc:
        assert exc.code == "A10_CONNECTION_NOT_CONNECTED"
    else:
        raise AssertionError("expected A10_CONNECTION_NOT_CONNECTED")
    forbidden = connected.post(
        f"{API}/jobs",
        {"kind": "ASSET_UPLOAD", "asset_id": asset["id"], "idempotency_key": str(uuid.uuid4())},
    )
    assert forbidden.status_code in (400, 403, 422)  # not client-requestable


def test_a06_r03_local_copy_is_kept_after_verification_and_drive_restores_it(
    connected: Api, user: Any, tmp_path: Path
) -> None:
    """15.3: the local copy stays after READY; when it is lost the Drive copy still serves the
    asset, and read_asset_bytes (A07's path) restores it the same way."""
    asset = put_asset(connected, "a.png", png(6, 6))
    run_jobs()
    path = blob_of(asset["id"], tmp_path)
    assert path.is_file()
    path.unlink()
    data = assets.read_asset_bytes(user.pk, uuid.UUID(asset["id"]), max_bytes=10_000)
    assert data == png(6, 6) and path.read_bytes() == png(6, 6)
    path.write_bytes(b"bit rot")  # a damaged local file is replaced from Drive too
    assert assets.read_asset_bytes(user.pk, uuid.UUID(asset["id"]), max_bytes=10_000) == png(6, 6)
    assert path.read_bytes() == png(6, 6)


def test_a06_r03_stale_failed_asset_waits_for_the_retry_window(connected: Api, user: Any) -> None:
    """The 10-minute window is measured from upload_enqueued_at."""
    asset = put_asset(connected, "a.png", png())
    fake_drive.inject_fault(user.pk, "*", "AUTH")
    run_jobs()
    connect_drive(connected)
    Asset.objects.filter(pk=asset["id"]).update(
        upload_enqueued_at=timezone.now() - timedelta(minutes=11)
    )
    assert assets.enqueue_due_uploads() == 1
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"

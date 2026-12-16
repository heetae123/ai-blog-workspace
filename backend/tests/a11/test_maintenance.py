"""A11: POST /admin/health/{process}/maintenance - ADMIN only, TEST installation only, audited."""

from __future__ import annotations

import json
from typing import Any

import pytest
from django.middleware.csrf import get_token
from django.test import Client, RequestFactory

from apps.adminops.models import EventLog
from apps.jobs.interfaces import Done, JobContext
from apps.jobs.models import Job
from tests.a09.support import Gate, drive_request, enqueue, register, run_in_thread, run_once
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)

PROCESSES = ["worker", "sync_scheduler", "asset_scheduler"]


def _url(process: str) -> str:
    return f"/api/v1/admin/health/{process}/maintenance"


def _post(client: Client, process: str, body: Any, **extra: Any) -> Any:
    return client.post(
        _url(process), data=json.dumps(body), content_type="application/json", **extra
    )


def _audit(process: str) -> list[EventLog]:
    return list(EventLog.objects.filter(action=f"admin.maintenance.{process}"))


@pytest.mark.parametrize("process", PROCESSES)
def test_a11_maintenance_admin_runs_one_pass_and_is_audited(
    process: str, admin_api: Client, admin: Any
) -> None:
    body = assert_matches(
        _post(admin_api, process, {"confirm": process}), "ProcessMaintenanceResult.json"
    )
    assert body["count"] == 0
    (record,) = _audit(process)
    assert record.kind == "AUDIT" and record.actor_id == admin.pk
    assert record.details == {"process": process, "count": 0}


def test_a11_maintenance_delegates_to_public_interfaces(
    admin_api: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("apps.jobs.interfaces.recover_expired_jobs", lambda: 3)
    monkeypatch.setattr("apps.posts.interfaces.enqueue_due_syncs", lambda now=None: 2)
    monkeypatch.setattr("apps.assets.interfaces.enqueue_due_uploads", lambda now=None: 5)
    counts = {p: _post(admin_api, p, {"confirm": p}).json()["count"] for p in PROCESSES}
    assert counts == {"worker": 3, "sync_scheduler": 2, "asset_scheduler": 5}
    assert "처리 3건" in _audit("worker")[0].message


def test_a11_maintenance_requires_login_and_admin(anon: Client, user_api: Client) -> None:
    assert_error_body(_post(anon, "worker", {"confirm": "worker"}), "AUTH_REQUIRED", 401)
    assert_error_body(_post(user_api, "worker", {"confirm": "worker"}), "PERMISSION_DENIED", 403)
    assert_error_body(_post(user_api, "nope", {}), "PERMISSION_DENIED", 403)
    assert _audit("worker") == []


@pytest.mark.parametrize(
    ("process", "body"),
    [
        ("nope", {"confirm": "nope"}),
        ("backend", {"confirm": "backend"}),
        ("worker", {}),
        ("worker", {"confirm": "sync_scheduler"}),
        ("worker", {"confirm": True}),
        ("worker", ["worker"]),
    ],
)
def test_a11_maintenance_needs_explicit_confirmation(
    process: str, body: Any, admin_api: Client
) -> None:
    assert_error_body(_post(admin_api, process, body), "VALIDATION_FAILED", 422)
    assert EventLog.objects.filter(action__startswith="admin.maintenance.").count() == 0


def test_a11_maintenance_is_refused_outside_the_test_installation(
    admin_api: Client, settings: Any
) -> None:
    settings.APP_ENV = "PROD"
    assert_error_body(_post(admin_api, "worker", {"confirm": "worker"}), "PERMISSION_DENIED", 403)
    assert _audit("worker") == []


def test_a11_maintenance_csrf_required(admin: Any) -> None:
    strict = Client(enforce_csrf_checks=True)
    strict.force_login(admin)
    assert_error_body(_post(strict, "worker", {"confirm": "worker"}), "CSRF_FAILED", 403)
    token = get_token(RequestFactory().get("/"))
    strict.cookies["aibw_test_csrftoken"] = token
    ok = _post(strict, "worker", {"confirm": "worker"}, HTTP_X_CSRFTOKEN=token)
    assert_matches(ok, "ProcessMaintenanceResult.json")


def test_a11_maintenance_get_is_not_allowed(admin_api: Client) -> None:
    assert admin_api.get(_url("worker")).status_code == 405


def test_a11_maintenance_really_recovers_an_expired_running_job(
    admin_api: Client, user: Any, fake_clock: Any, no_jitter: None
) -> None:
    """Not mocked: a RUNNING job whose lease expired moves on through the endpoint."""
    gate = Gate()

    def handler(ctx: JobContext) -> Done:
        gate.block()
        return Done()

    register("DRIVE_SYNC", handler)
    job = enqueue(user, drive_request())
    thread = run_in_thread(lambda: run_once())
    gate.wait_inside()
    assert Job.objects.get(id=job.id).state == "RUNNING"

    fake_clock.advance(61)  # the lease (60 s) ran out while the worker was stuck
    body = assert_matches(
        _post(admin_api, "worker", {"confirm": "worker"}), "ProcessMaintenanceResult.json"
    )
    assert body["count"] == 1
    row = Job.objects.get(id=job.id)
    assert row.error is not None
    assert row.state == "RETRYING" and row.error["code"] == "A09_LEASE_EXPIRED"
    assert _audit("worker")[0].details == {"process": "worker", "count": 1}
    gate.release.set()
    thread.join(10)


def test_a11_maintenance_is_refused_in_staging(admin_api: Client, settings: Any) -> None:
    settings.APP_ENV = "STAGING"
    assert_error_body(_post(admin_api, "worker", {"confirm": "worker"}), "PERMISSION_DENIED", 403)
    assert _audit("worker") == []

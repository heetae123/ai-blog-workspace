"""A11-R04 (notifications): notify(), job listener, read state, retention, isolation."""

from __future__ import annotations

import json
import uuid
from datetime import timedelta
from typing import Any

import pytest
from django.core.management import call_command
from django.test import Client
from django.utils import timezone

from apps.accounts.models import User
from apps.adminops import maintenance, notifications
from apps.adminops.interfaces import notify, notify_admins, unread_count
from apps.adminops.models import EventLog, Notification
from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import Done, JobEvent, NeedsReview, beat
from apps.jobs.models import Job, ProcessHeartbeat
from shared.errors import AppError
from tests.a09.support import drive_request, enqueue, register, row
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)
LIST = "/api/v1/notifications"


def _page(client: Client, query: str = "") -> dict[str, Any]:
    return assert_matches(client.get(f"{LIST}?{query}"), "NotificationPage.json")


def _post(client: Client, path: str) -> Any:
    return client.post(path, data="", content_type="application/json")


def _make(owner: Any, n: int = 1, **kw: Any) -> list[uuid.UUID]:
    made = [
        notify(
            owner.pk,
            kind=kw.get("kind", "SYSTEM"),
            severity=kw.get("severity", "INFO"),
            title=f"제목 {i}",
            body="본문",
            target=kw.get("target", "/jobs"),
        )
        for i in range(n)
    ]
    return [m for m in made if m is not None]


# --- interface -------------------------------------------------------------------------------


def test_a11_r04_notify_creates_and_dedupes(user: Any, other: Any) -> None:
    first = notify(user.pk, kind="BACKUP", severity="ERROR", title="t", body="b", dedupe_key="k1")
    assert first is not None
    assert (
        notify(user.pk, kind="BACKUP", severity="ERROR", title="t2", body="b", dedupe_key="k1")
        is None
    )
    assert notify(other.pk, kind="BACKUP", severity="ERROR", title="t", body="b", dedupe_key="k1")
    assert notify(user.pk, kind="SYSTEM", severity="INFO", title="a", body="b") is not None
    assert notify(user.pk, kind="SYSTEM", severity="INFO", title="a", body="b") is not None
    assert Notification.objects.filter(owner=user).count() == 3
    assert unread_count(user.pk) == 3


@pytest.mark.parametrize(
    "target", ["http://evil.example/x", "//evil.example", "jobs/1", "\\x", "/a b"]
)
def test_a11_r04_notify_rejects_foreign_targets(user: Any, target: str) -> None:
    with pytest.raises(ValueError):
        notify(user.pk, kind="SYSTEM", severity="INFO", title="t", body="b", target=target)
    assert Notification.objects.count() == 0


def test_a11_r04_notify_limits_and_redaction(user: Any) -> None:
    note_id = notify(
        user.pk,
        kind="SYSTEM",
        severity="INFO",
        title="T" * 500,
        body="password=hunter2 " + "b" * 3000,
    )
    assert note_id is not None
    row_ = Notification.objects.get(id=note_id)
    assert len(row_.title) == 120 and len(row_.message) == 1000
    assert "hunter2" not in row_.message
    with pytest.raises(ValueError):
        notify(user.pk, kind="NOPE", severity="INFO", title="t", body="b")  # type: ignore[arg-type]


def test_a11_r04_notify_admins_reaches_active_admins_only(
    admin: Any, admin2: Any, user: Any
) -> None:
    User.objects.filter(pk=admin2.pk).update(is_active=False)
    created = notify_admins(kind="SYSTEM", severity="ERROR", title="t", body="b", dedupe_key="d")
    assert created == 1
    assert Notification.objects.filter(owner=admin).count() == 1
    assert Notification.objects.filter(owner__in=[admin2, user]).count() == 0
    assert notify_admins(kind="SYSTEM", severity="ERROR", title="t", body="b", dedupe_key="d") == 0


# --- job transitions (real worker) --------------------------------------------------------------


def _fail_with(code: str, retryable: bool = False) -> Any:
    def handler(ctx: Any) -> Done:
        raise AppError(code, 502, "외부 서비스 오류입니다.", retryable)

    return handler


def test_a11_r04_failed_job_notifies_its_owner_exactly_once(
    user: Any, other: Any, user_api: Client
) -> None:
    register("POST_DELETE", _fail_with("A05_DRIVE_BROKEN"))
    job = enqueue(user, drive_request(kind="POST_DELETE"))
    call_command("run_worker", once=True)
    body = _page(user_api)
    assert body["unread_count"] == 1
    item = body["items"][0]
    assert item["kind"] == "JOB_FAILED" and item["severity"] == "ERROR"
    assert item["title"] == "글 영구 삭제 실패"
    assert item["message"] == "외부 서비스 오류입니다."
    assert item["target"] == f"/jobs/{job.id}" and item["job_id"] == str(job.id)
    assert item["read"] is False and item["read_at"] is None
    assert not Notification.objects.filter(owner=other).exists()


def test_a11_r04_connection_errors_point_to_connection_settings(user: Any) -> None:
    register("DRIVE_SYNC", _fail_with("A10_CONNECTION_REAUTH_REQUIRED"))
    enqueue(user, drive_request())
    call_command("run_worker", once=True)
    note = Notification.objects.get(owner=user)
    assert note.target == "/settings/connections" and note.title == "Drive 저장 실패"


def test_a11_r04_retry_attempts_do_not_notify_until_failed(
    user: Any, no_jitter: None, fake_clock: Any
) -> None:
    register("DRIVE_SYNC", _fail_with("A05_FLAKY", retryable=True), max_attempts=2)
    job = enqueue(user, drive_request())
    call_command("run_worker", once=True)
    assert row(job.id).state == "RETRYING"
    assert Notification.objects.count() == 0
    fake_clock.advance(seconds=600)
    call_command("run_worker", once=True)
    assert row(job.id).state == "FAILED"
    assert Notification.objects.filter(owner=user, kind="JOB_FAILED").count() == 1
    # A manual retry that fails again is a new transition: a second notification.
    jobs.retry(job.id, actor_id=user.pk)
    fake_clock.advance(seconds=600)
    call_command("run_worker", once=True)
    fake_clock.advance(seconds=600)
    call_command("run_worker", once=True)
    assert Notification.objects.filter(owner=user, kind="JOB_FAILED").count() == 2


def test_a11_r04_review_required_and_done_notifications(user: Any) -> None:
    register(
        "DRIVE_SYNC",
        lambda ctx: NeedsReview("CONFLICT", ("KEEP_MINE",), "Drive와 내용이 다릅니다."),
    )
    register("POST_DELETE", lambda ctx: Done(summary={"deleted": True}))
    register("VERSION_PRESERVE", lambda ctx: Done())
    review = enqueue(user, drive_request())
    done = enqueue(user, drive_request(kind="POST_DELETE"))
    quiet = enqueue(user, drive_request(kind="VERSION_PRESERVE"))
    call_command("run_worker", once=True)
    by_kind = {n.kind: n for n in Notification.objects.filter(owner=user)}
    assert set(by_kind) == {"JOB_REVIEW", "JOB_DONE"}  # VERSION_PRESERVE success is silent
    assert (by_kind["JOB_REVIEW"].severity, by_kind["JOB_REVIEW"].title) == (
        "WARNING",
        "Drive 저장 확인 필요",
    )
    assert by_kind["JOB_REVIEW"].message == "Drive와 내용이 다릅니다."
    assert by_kind["JOB_REVIEW"].job_id == review.id
    assert (by_kind["JOB_DONE"].severity, by_kind["JOB_DONE"].title) == (
        "INFO",
        "글 영구 삭제 완료",
    )
    assert by_kind["JOB_DONE"].job_id == done.id
    assert row(quiet.id).state == "SUCCESS"


def test_a11_r04_cancelled_job_is_logged_but_not_notified(user: Any) -> None:
    register("DRIVE_SYNC", lambda ctx: Done())
    job = enqueue(user, drive_request())
    jobs.cancel(job.id, actor_id=user.pk)
    assert Notification.objects.count() == 0
    log = EventLog.objects.get(job_id=job.id, action="job.cancelled")
    assert (log.module, log.kind, log.level) == ("a09", "EVENT", "INFO")


def test_a11_r04_job_log_rows_carry_details_and_error_code(user: Any) -> None:
    register("POST_DELETE", _fail_with("A05_DRIVE_BROKEN"))
    job = enqueue(user, drive_request(kind="POST_DELETE"))
    call_command("run_worker", once=True)
    log = EventLog.objects.get(job_id=job.id, action="job.failed")
    assert log.level == "ERROR" and log.error_code == "A05_DRIVE_BROKEN"
    assert log.details == {
        "kind": "POST_DELETE",
        "state": "FAILED",
        "attempt": 1,
        "review_reason": None,
    }
    # E2E-D4: the message is Korean; the raw kind/state stay in the structured details only.
    assert log.message == "글 영구 삭제 작업: 실패"
    assert "POST_DELETE" not in log.message and "FAILED" not in log.message
    (note,) = Notification.objects.filter(job_id=job.id)
    assert note.title == "글 영구 삭제 실패"
    assert log.trace_id == row(job.id).trace_id


def test_a11_r04_superseded_failures_are_not_notified(user: Any) -> None:
    from apps.adminops.listener import on_job_event

    job = enqueue_stub(user)
    event = JobEvent(
        job_id=job.id,
        owner_id=user.pk,
        kind="DRIVE_SYNC",
        from_state="RUNNING",
        to_state="FAILED",
        attempt=1,
        error_code="A09_SUPERSEDED",
        review_reason=None,
        post_id=None,
        asset_id=None,
        destination_id=None,
        completed_steps=(),
        trace_id=None,
        occurred_at=timezone.now(),
    )
    on_job_event(event)
    assert Notification.objects.count() == 0


def enqueue_stub(user: Any) -> Any:
    register("DRIVE_SYNC", lambda ctx: Done())
    return enqueue(user, drive_request())


# --- API -------------------------------------------------------------------------------------


def test_a11_r04_notifications_require_login(anon: Client) -> None:
    assert_error_body(anon.get(LIST), "AUTH_REQUIRED", 401)
    assert_error_body(_post(anon, f"{LIST}/read-all"), "AUTH_REQUIRED", 401)
    assert_error_body(_post(anon, f"{LIST}/{uuid.uuid4()}/read"), "AUTH_REQUIRED", 401)


def test_a11_r04_list_paging_filters_and_unread_count(user: Any, user_api: Client) -> None:
    ids = _make(user, 5)
    first = notifications.Notification.objects.get(id=ids[0])
    first.read_at = timezone.now()
    first.save()
    page = _page(user_api, "limit=2")
    assert len(page["items"]) == 2 and page["next_cursor"] and page["unread_count"] == 4
    titles = [i["title"] for i in page["items"]]
    rest = _page(user_api, f"limit=10&cursor={page['next_cursor']}")
    assert [i["title"] for i in page["items"] + rest["items"]] == [
        f"제목 {i}" for i in (4, 3, 2, 1, 0)
    ]
    assert titles == ["제목 4", "제목 3"]
    assert rest["unread_count"] == 4  # independent of the cursor
    unread = _page(user_api, "unread=true")
    assert len(unread["items"]) == 4 and all(not i["read"] for i in unread["items"])
    assert unread["unread_count"] == 4
    assert len(_page(user_api)["items"]) == 5  # default limit 20
    assert_error_body(user_api.get(f"{LIST}?limit=0"), "VALIDATION_FAILED", 422)
    assert_error_body(user_api.get(f"{LIST}?unread=maybe"), "VALIDATION_FAILED", 422)
    mixed = user_api.get(f"{LIST}?unread=true&cursor={page['next_cursor']}")
    assert_error_body(mixed, "VALIDATION_FAILED", 422)


def test_a11_r04_default_page_size_is_20(user: Any, user_api: Client) -> None:
    _make(user, 25)
    page = _page(user_api)
    assert len(page["items"]) == 20 and page["next_cursor"]
    assert page["unread_count"] == 25


def test_a11_r04_read_is_idempotent_and_owner_isolated(
    user: Any, other: Any, user_api: Client
) -> None:
    mine = _make(user)[0]
    theirs = _make(other)[0]
    assert _post(user_api, f"{LIST}/{mine}/read").status_code == 204
    first_read_at = Notification.objects.get(id=mine).read_at
    assert _post(user_api, f"{LIST}/{mine}/read").status_code == 204
    assert Notification.objects.get(id=mine).read_at == first_read_at
    assert_error_body(_post(user_api, f"{LIST}/{theirs}/read"), "NOT_FOUND", 404)
    assert_error_body(_post(user_api, f"{LIST}/{uuid.uuid4()}/read"), "NOT_FOUND", 404)
    assert Notification.objects.get(id=theirs).read_at is None
    assert [i["id"] for i in _page(user_api)["items"]] == [str(mine)]
    assert _page(user_api)["items"][0]["read"] is True


def test_a11_r04_read_all_only_touches_the_caller(user: Any, other: Any, user_api: Client) -> None:
    _make(user, 3)
    _make(other, 2)
    assert _post(user_api, f"{LIST}/read-all").status_code == 204
    assert _post(user_api, f"{LIST}/read-all").status_code == 204
    assert _page(user_api)["unread_count"] == 0
    assert unread_count(other.pk) == 2


def test_a11_r04_any_role_reads_own_and_admin_cannot_read_others(
    admin: Any, admin_api: Client, user: Any
) -> None:
    _make(user)
    _make(admin)
    assert len(_page(admin_api)["items"]) == 1


def test_a11_r04_response_has_no_internal_fields(user: Any, user_api: Client) -> None:
    notify(user.pk, kind="BACKUP", severity="INFO", title="t", body="b", dedupe_key="secret-key")
    text = json.dumps(_page(user_api))
    assert "secret-key" not in text and "dedupe" not in text and "owner" not in text


# --- retention -------------------------------------------------------------------------------


def test_a11_r04_retention_read_30_days_unread_90_days(user: Any) -> None:
    now = timezone.now()

    def make(created_days: int, read_days: int | None) -> uuid.UUID:
        nid = _make(user)[0]
        assert nid is not None
        Notification.objects.filter(id=nid).update(
            created_at=now - timedelta(days=created_days),
            read_at=None if read_days is None else now - timedelta(days=read_days),
        )
        return nid

    keep_read = make(100, 29)
    drop_read = make(100, 31)
    keep_unread = make(89, None)
    drop_unread = make(91, None)
    maintenance.prune()
    left = set(Notification.objects.values_list("id", flat=True))
    assert left == {keep_read, keep_unread}
    assert drop_read not in left and drop_unread not in left


def test_a11_r04_retention_per_user_cap_removes_oldest_read_first(
    user: Any, other: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notifications, "PER_USER_CAP", 5)
    now = timezone.now()
    ids = [i for i in _make(user, 8) if i]
    for age, nid in enumerate(ids):  # ids[0] is the oldest
        Notification.objects.filter(id=nid).update(
            created_at=now - timedelta(hours=10 - age),
            read_at=now if age in (0, 1, 2, 5) else None,
        )
    _make(other, 2)
    notifications.prune()
    left = set(Notification.objects.filter(owner=user).values_list("id", flat=True))
    assert left == set(ids[3:])  # the 3 oldest read ones went; unread are never removed by the cap
    assert Notification.objects.filter(owner=other).count() == 2


# --- process watchdog ------------------------------------------------------------------------


def test_a11_r04_stuck_process_notifies_admins_once_per_day(
    admin: Any, user: Any, admin_api: Client, user_api: Client
) -> None:
    beat("worker", "h:1")
    ProcessHeartbeat.objects.update(last_beat_at=timezone.now() - timedelta(minutes=4))
    assert maintenance.check_process_stale(force=True) == 0  # 4 minutes: not yet
    ProcessHeartbeat.objects.update(last_beat_at=timezone.now() - timedelta(minutes=6))
    assert maintenance.check_process_stale(force=True) == 1
    assert maintenance.check_process_stale(force=True) == 0  # deduplicated for the day
    note = Notification.objects.get(owner=admin)
    assert (note.kind, note.severity, note.title) == ("SYSTEM", "ERROR", "작업 처리기가 멈춤")
    assert note.target == "/admin/health" and "worker" in note.message
    assert not Notification.objects.filter(owner=user).exists()


def test_a11_r04_stuck_process_is_found_while_serving_requests(
    admin: Any, admin_api: Client
) -> None:
    beat("sync_scheduler", "h:2")
    ProcessHeartbeat.objects.update(last_beat_at=timezone.now() - timedelta(minutes=10))
    page = _page(admin_api)  # the first request after the process stopped triggers the check
    assert page["unread_count"] in (0, 1)
    assert Notification.objects.filter(owner=admin, title="작업 처리기가 멈춤").count() == 1
    maintenance.reset_watchdog()
    _page(admin_api)
    assert Notification.objects.filter(owner=admin, title="작업 처리기가 멈춤").count() == 1


def test_a11_r04_replaced_process_instance_does_not_alert(admin: Any) -> None:
    beat("worker", "old:1")
    ProcessHeartbeat.objects.update(last_beat_at=timezone.now() - timedelta(hours=1))
    beat("worker", "new:2")
    assert maintenance.check_process_stale(force=True) == 0


def test_a11_r04_job_rows_are_untouched_by_listener_failures(user: Any, monkeypatch: Any) -> None:
    from apps.adminops import listener

    def broken(event: JobEvent) -> None:
        raise RuntimeError("listener bug")

    monkeypatch.setattr(listener, "_LOGGED", {"FAILED": 40})
    monkeypatch.setattr(listener.records, "write_event", broken)
    register("POST_DELETE", _fail_with("A05_X"))
    job = enqueue(user, drive_request(kind="POST_DELETE"))
    call_command("run_worker", once=True)
    assert row(job.id).state == "FAILED"
    assert Job.objects.count() == 1

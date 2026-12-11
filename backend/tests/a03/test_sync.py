"""A03-R04: server-side Drive sync scheduling (13.5) and the A05-facing sync interfaces."""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import pytest
from django.core.management import call_command
from django.utils import timezone

from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import Done, JobContext, JobRequestData
from apps.jobs.models import Job
from apps.posts import interfaces
from apps.posts.models import Post, PostReadCache, PostSnapshot
from shared.errors import AppError
from tests.a03.fake_drive import FakeDrive
from tests.a03.helpers import Api, body_of, connect_drive, create_post, doc_of, fetch, key, save
from tests.a09.support import make_worker, run_once
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"


def register_sync(handler: Any = None, *, validate: bool = True) -> None:
    """Register DRIVE_SYNC the way A05 does: validator calls the A03 intake, executor reconciles."""

    def check(request: JobRequestData, owner_id: uuid.UUID) -> None:
        assert request.post_id is not None and request.revision is not None
        interfaces.ensure_drive_connected(owner_id)
        interfaces.prepare_sync(owner_id, request.post_id, request.revision, request.content_hash)

    jobs.register_handler(
        "DRIVE_SYNC",
        handler or (lambda ctx: Done({})),
        validate=check if validate else None,
        concurrency_key=lambda r: f"post:{r.post_id}:drive",
        client_requestable=True,
        supersede_pending=True,
    )


def later(seconds: float = 61) -> Any:
    return timezone.now() + timedelta(seconds=seconds)


def jobs_of(post_id: str) -> list[Job]:
    return list(Job.objects.filter(post_id=post_id).order_by("created_at"))


@pytest.fixture
def connected(api: Api) -> Api:
    connect_drive(api)
    return api


def test_scheduler_enqueues_drive_sync_after_the_delay(connected: Api, user: Any) -> None:
    """A03-R04: first unsynced change + 60 s -> one DRIVE_SYNC job (PENDING), snapshot pinned."""
    register_sync()
    post = create_post(connected, "예약 저장")
    save(connected, post, doc_of("예약될 본문"))
    row = Post.objects.get(id=post["id"])
    assert row.sync_dirty_since is not None and row.sync_enqueued_revision is None

    assert interfaces.enqueue_due_syncs(timezone.now()) == 0  # too early
    assert jobs_of(post["id"]) == []
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    (job,) = jobs_of(post["id"])
    assert (job.kind, job.state, job.owner_id, job.revision) == (
        "DRIVE_SYNC",
        "PENDING",
        user.pk,
        1,
    )
    assert (
        job.dedupe_key == f"DRIVE_SYNC:{post['id']}:1"
        and job.concurrency_key == f"post:{post['id']}:drive"
    )
    row.refresh_from_db()
    assert row.sync_enqueued_revision == 1 and row.sync_enqueued_at and row.sync_dirty_since is None
    assert PostSnapshot.objects.get(post_id=row.id, revision=1).pinned is True
    # nothing new until the retry window: the pending job is not duplicated
    assert interfaces.enqueue_due_syncs(later(120)) == 0
    assert len(jobs_of(post["id"])) == 1
    visible = body_of(connected.get("/api/v1/jobs"))["items"]
    assert [j["kind"] for j in visible] == ["DRIVE_SYNC"] and visible[0]["state"] == "PENDING"


def test_scheduler_waits_for_a_connected_drive_and_resumes(api: Api) -> None:
    """A03-R04: no CONNECTED Drive -> nothing enqueued, saving continues; reconnect resumes."""
    register_sync()
    post = create_post(api, "연결 대기")
    save(api, post, doc_of("본문 1"))
    save(api, post, doc_of("본문 2"))  # editing keeps working without Drive
    assert interfaces.enqueue_due_syncs(later(61)) == 0
    assert (
        jobs_of(post["id"]) == [] and PostSnapshot.objects.filter(post_id=post["id"]).count() == 1
    )
    connect_drive(api)
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    assert jobs_of(post["id"])[0].revision == 2


def test_scheduler_skips_when_no_executor_is_registered(connected: Api) -> None:
    """A03-R04: DRIVE_SYNC without a registered executor (A09_KIND_NOT_AVAILABLE) is
    skipped quietly."""
    post = create_post(connected, "실행기 없음")
    save(connected, post, doc_of("본문"))
    assert interfaces.enqueue_due_syncs(later(61)) == 0
    assert Job.objects.count() == 0
    assert Post.objects.get(id=post["id"]).sync_dirty_since is not None  # still waiting


def test_job_stays_pending_without_validator_or_worker(connected: Api) -> None:
    """A03-R04: with a bare executor the job is PENDING (A09 behaviour) and re-enqueue is
    deduped."""
    register_sync(validate=False)
    post = create_post(connected, "단순 등록")
    save(connected, post, doc_of("본문"))
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    assert interfaces.enqueue_due_syncs(later(70)) == 0 or len(jobs_of(post["id"])) == 1
    assert [j.state for j in jobs_of(post["id"])] == ["PENDING"]


def test_new_revision_supersedes_the_pending_job(connected: Api) -> None:
    """A03-R04: a newer revision is scheduled again; the older PENDING job is cancelled
    (A09_SUPERSEDED)."""
    register_sync()
    post = create_post(connected, "새 버전")
    save(connected, post, doc_of("v1"))
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    save(connected, post, doc_of("v2"))
    assert (
        interfaces.enqueue_due_syncs(later(30)) == 0
    )  # 60 s since the *new* dirty mark not elapsed
    assert interfaces.enqueue_due_syncs(later(130)) == 1
    first, second = jobs_of(post["id"])
    assert (first.state, first.error["code"]) == ("CANCELLED", "A09_SUPERSEDED")  # type: ignore[index]
    assert (second.state, second.revision) == ("PENDING", 2)
    # both snapshots were pinned at intake, so the superseded one is still readable by A05
    # until reconcile
    assert interfaces.build_original(user_id(post), uuid.UUID(post["id"]), 2) is not None


def user_id(post: dict[str, Any]) -> uuid.UUID:
    return Post.objects.get(id=post["id"]).owner_id


def test_failed_sync_is_enqueued_again_up_to_three_times(connected: Api) -> None:
    """A03-R04: a failed sync of the same revision is re-enqueued after 10 minutes, 3 times at most
    (so one intake plus three automatic re-enqueues)."""
    attempts: list[int] = []

    def failing(ctx: JobContext) -> Done:
        attempts.append(ctx.attempt)
        raise AppError("A05_DRIVE_PERMISSION_DENIED", 502, "거부", False)

    register_sync(failing)
    post = create_post(connected, "재접수")
    save(connected, post, doc_of("본문"))
    moment = 61.0
    for round_ in range(1, 6):
        enqueued = interfaces.enqueue_due_syncs(later(moment))
        assert enqueued == (1 if round_ <= 4 else 0), round_
        run_once(make_worker())
        moment += 601
    states = [j.state for j in jobs_of(post["id"])]
    assert states == ["FAILED"] * 4 and len(attempts) == 4
    row = Post.objects.get(id=post["id"])
    assert row.sync_auto_attempts == 3  # the first intake is not counted
    save(connected, post, doc_of("새 본문"))
    assert (
        Post.objects.get(id=post["id"]).sync_auto_attempts == 0
    )  # a new revision resets the budget


@pytest.mark.django_db(transaction=True)  # the worker runs the executor in its own thread
def test_real_flow_create_save_schedule_run_reconcile(connected: Api, user: Any) -> None:
    """A03-R04: create -> autosave -> scheduler -> worker (A05-style executor) -> verified cache."""
    drive = FakeDrive()

    def executor(ctx: JobContext) -> Done:
        pid, rev = ctx.request.post_id, ctx.request.revision
        assert pid is not None and rev is not None
        original = interfaces.build_original(ctx.owner_id, pid, rev)
        assert original is not None
        ref = drive.upload(original)
        interfaces.reconcile_verified(ctx.owner_id, pid, rev, original.content_hash, ref)
        return Done({"post_id": str(pid), "revision": rev})

    register_sync(executor)
    interfaces.register_original_store(drive)
    post = create_post(connected, "끝까지")
    save(connected, post, doc_of("끝까지 가는 본문"))
    assert interfaces.sync_overview(user.pk).unsynced == 1
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    run_once(make_worker())
    (job,) = jobs_of(post["id"])
    assert job.state == "SUCCESS", job.error
    synced = fetch(connected, post["id"])
    assert synced["synced_revision"] == synced["revision"] == 1
    assert interfaces.sync_overview(user.pk) == interfaces.SyncOverview(posts=1, unsynced=0)
    assert not PostSnapshot.objects.filter(post_id=post["id"]).exists()
    assert PostReadCache.objects.filter(post_id=post["id"], revision=1).exists()
    snap = assert_matches(connected.get(f"{POSTS}/{post['id']}/document"), "DocumentSnapshot.json")
    assert snap["source"] == "VERIFIED_CACHE"
    assert interfaces.enqueue_due_syncs(later(3600)) == 0  # fully synced: nothing to do


def test_conditions_for_being_due(connected: Api) -> None:
    """A03-R04: revision 0 is never synced; trashed unsynced text still is; synced posts are not."""
    register_sync()
    empty = create_post(connected, "빈 글")
    trashed = create_post(connected, "휴지통 글")
    save(connected, trashed, doc_of("지키려는 본문"))
    connected.delete(f"{POSTS}/{trashed['id']}")
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    assert jobs_of(empty["id"]) == [] and len(jobs_of(trashed["id"])) == 1


def test_scheduler_settings_and_management_command(connected: Api, settings: Any) -> None:
    """A03-R04: AIBW_SYNC_* settings are honoured; `manage.py run_sync_scheduler --once`
    runs one pass."""
    register_sync()
    post = create_post(connected, "명령 실행")
    save(connected, post, doc_of("본문"))
    call_command("run_sync_scheduler", "--once")
    assert jobs_of(post["id"]) == []  # the default 60 s delay has not passed
    settings.AIBW_SYNC_DELAY_SECONDS = 0
    call_command("run_sync_scheduler", "--once")
    assert [j.kind for j in jobs_of(post["id"])] == ["DRIVE_SYNC"]
    call_command("run_sync_scheduler", "--once")  # second pass: still one job
    assert len(jobs_of(post["id"])) == 1


def test_immediate_sync_request_goes_through_the_same_validator(api: Api) -> None:
    """A03-R04: POST /jobs DRIVE_SYNC: stale revision 409, no Drive 409 A10 code, then accepted."""
    register_sync()
    post = create_post(api, "지금 저장")
    save(api, post, doc_of("본문"))
    request = {"kind": "DRIVE_SYNC", "post_id": post["id"], "revision": 1, "idempotency_key": key()}
    assert_error_body(api.post("/api/v1/jobs", request), "A10_CONNECTION_NOT_CONNECTED", 409)
    connect_drive(api)
    stale = {**request, "revision": 0, "idempotency_key": key()}
    conflict = assert_error_body(api.post("/api/v1/jobs", stale), "REVISION_CONFLICT", 409)
    assert conflict["details"]["current_revision"] == 1
    empty = create_post(api, "빈 글")
    zero = {**request, "post_id": empty["id"], "revision": 0, "idempotency_key": key()}
    assert_error_body(api.post("/api/v1/jobs", zero), "VALIDATION_FAILED", 422)
    accepted = api.post("/api/v1/jobs", request)
    assert accepted.status_code == 202
    assert Post.objects.get(id=post["id"]).sync_enqueued_revision == 1
    other = Api()
    other_user_post = create_post(api, "남의 것이 될 글")
    from tests.a03.helpers import make_user

    make_user("third@example.com")
    other.login("third@example.com")
    foreign = {**request, "post_id": other_user_post["id"], "idempotency_key": key()}
    assert other.post("/api/v1/jobs", foreign).status_code in (404, 409)


def test_prepare_sync_guards(api: Api, user: Any) -> None:
    """A03-R04: prepare_sync/pin_snapshot reject other revisions, hashes and foreign posts."""
    post = create_post(api, "가드")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("본문"))
    row = Post.objects.get(id=pid)
    for revision, content_hash in ((2, None), (1, "0" * 64)):
        with pytest.raises(AppError) as err:
            interfaces.prepare_sync(user.pk, pid, revision, content_hash)
        assert err.value.code == "REVISION_CONFLICT"
        assert err.value.details and err.value.details["current_revision"] == 1
    with pytest.raises(AppError) as err:
        interfaces.pin_snapshot(user.pk, pid, 5)
    assert err.value.code == "REVISION_CONFLICT"
    interfaces.prepare_sync(user.pk, pid, 1, row.content_hash)
    interfaces.prepare_sync(user.pk, pid, 1)  # repeatable
    with pytest.raises(AppError) as err:
        interfaces.prepare_sync(uuid.uuid4(), pid, 1)
    assert err.value.code == "NOT_FOUND"

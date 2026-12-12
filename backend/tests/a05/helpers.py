"""A05 test helpers: the end-to-end sync driver and Drive-side assertions."""

from __future__ import annotations

import json
import urllib.parse
import uuid
from datetime import timedelta
from typing import Any

from django.utils import timezone

from apps.drive.adapters import fake_drive
from apps.drive.models import DrivePostFile, DriveRoot
from apps.jobs.models import Job
from apps.posts import interfaces as posts
from tests.a03.helpers import Api, body_of, create_post, doc_of, save
from tests.a09.support import make_worker, run_once

API = "/api/v1"


def connect_drive(api: Api, code: str | None = None) -> None:
    """Connect Google Drive through the real (fake-provider) A10 OAuth flow."""
    started = api.post(f"{API}/auth/connections/google_drive/start")
    assert started.status_code == 200, started.content
    parsed = urllib.parse.urlsplit(json.loads(started.content)["authorization_url"])
    query = dict(urllib.parse.parse_qsl(parsed.query))
    if code is not None:
        query["code"] = code
    landing = api.client.get(f"{parsed.path}?{urllib.parse.urlencode(query)}")
    assert landing.status_code == 302 and "connected=google_drive" in landing["Location"], landing


def later(seconds: float = 61) -> Any:
    return timezone.now() + timedelta(seconds=seconds)


def run_jobs() -> int:
    """The worker loop drains what is runnable now (``run_worker --once``)."""
    return run_once(make_worker())


def sync_now(times: int = 1) -> None:
    """Scheduler pass (60 s after the edit) then the worker: the real production path."""
    for _ in range(times):
        posts.enqueue_due_syncs(later(61))
        run_jobs()


def jobs_of(post_id: str, kind: str | None = None) -> list[Job]:
    qs = Job.objects.filter(post_id=post_id)
    if kind:
        qs = qs.filter(kind=kind)
    return list(qs.order_by("created_at"))


def new_post(api: Api, title: str, *texts: str) -> dict[str, Any]:
    post = create_post(api, title)
    if texts:
        save(api, post, doc_of(*texts))
    return post


def synced_post(api: Api, title: str = "글", *texts: str) -> dict[str, Any]:
    post = new_post(api, title, *(texts or ("본문",)))
    sync_now()
    return post


def edit(api: Api, post: dict[str, Any], *texts: str) -> dict[str, Any]:
    return save(api, post, doc_of(*texts))


def root_of(owner_id: uuid.UUID) -> DriveRoot:
    return DriveRoot.objects.get(owner_id=owner_id)


def pf_of(post_id: str) -> DrivePostFile:
    return DrivePostFile.objects.get(post_id=post_id)


def originals(owner_id: uuid.UUID) -> list[str]:
    return fake_drive.file_ids(owner_id, kind="post_original")


def versions_files(owner_id: uuid.UUID) -> list[str]:
    return fake_drive.file_ids(owner_id, kind="post_version")


def status_of(api: Api, post_id: str | None = None, **params: Any) -> Any:
    query = dict(params)
    if post_id:
        query["post_id"] = post_id
    return api.get(f"{API}/storage/drive/status", **query)


def jbody(resp: Any) -> Any:
    return body_of(resp)


def forge_remote(owner_id: uuid.UUID, post: dict[str, Any], *texts: str) -> None:
    """Edit the Drive original in Drive (outside the service) into another valid PostOriginal."""
    from apps.converter import interfaces as converter

    file_id = pf_of(post["id"]).file_id or ""
    original = json.loads(fake_drive.read_content(owner_id, file_id))
    result = converter.convert({"source": "JSON", "target": "JSON", "document": doc_of(*texts)})
    original["document"] = result["document"]
    original["content_hash"] = result["output_hash"]
    original["meta"]["title"] = "Drive에서 바꾼 제목"
    fake_drive.external_edit(
        owner_id,
        file_id,
        json.dumps(original, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode(),
    )


def job_body(api: Api, job_id: Any) -> dict[str, Any]:
    resp = api.get(f"{API}/jobs/{job_id}")
    assert resp.status_code == 200, resp.content
    body: dict[str, Any] = body_of(resp)
    return body


def resolve(api: Api, job_id: Any, decision: str, token: str | None = None) -> Any:
    review = job_body(api, job_id)["review"]
    return api.post(
        f"{API}/jobs/{job_id}/resolve",
        {
            "decision": decision,
            "review_token": token or review["token"],
            "idempotency_key": str(uuid.uuid4()),
        },
    )


def force_due(job: Any) -> None:
    """Make a RETRYING job runnable now (the backoff wait is not what is under test)."""
    Job.objects.filter(pk=job.pk).update(next_attempt_at=timezone.now())

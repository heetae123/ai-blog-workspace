"""A09-Orchestration test support: every module wired like production (A03, A05, A06, A07, A09
orchestration), the fake Drive and fake GitHub, and the end-to-end scenario builders. Test files
import the fixtures from here; the state of a post is built through the HTTP API and the real
worker, never injected."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from django.db import connections

from apps.assets.handlers import register_handlers as register_asset_handlers
from apps.assets.usage import SINK
from apps.drive.handlers import register_handlers as register_drive_handlers
from apps.drive.store import STORE
from apps.jobs import interfaces as jobs_interfaces
from apps.jobs.models import Job
from apps.jobs.orchestration.registration import register as register_orchestration
from apps.posts import registry
from apps.posts.interfaces import register_asset_usage_sink, register_original_store
from apps.publish.handlers import register_handlers as register_publish_handlers
from tests.a03.helpers import Api, body_of, create_post, doc_of, make_user, save
from tests.a05.helpers import connect_drive, run_jobs, sync_now
from tests.a06.helpers import png, put_asset, with_asset_nodes
from tests.a07.helpers import (
    connect_github,
    publish_now,
    save_settings,
    seed_default_repo,
    status_of,
    submit,
    unpublish_request,
)
from tests.a08.helpers import relate

API = "/api/v1"

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def isolated_registry() -> Iterator[None]:
    """Override of the A09-Core fixture: these tests need the real executors."""
    yield


@pytest.fixture(autouse=True)
def _db(transactional_db: None) -> Iterator[None]:
    yield
    connections.close_all()


@pytest.fixture(autouse=True)
def _ports(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, settings: Any) -> None:
    settings.AIBW_DATA_DIR = tmp_path
    settings.AIBW_EXTERNAL_MODE = "fake"
    monkeypatch.setattr(jobs_interfaces, "_HANDLERS", {})
    monkeypatch.setattr(registry, "_original_store", None)
    monkeypatch.setattr(registry, "_asset_sink", None)
    register_drive_handlers()
    register_asset_handlers()
    register_publish_handlers()
    register_orchestration()
    register_original_store(STORE)
    register_asset_usage_sink(SINK)


@pytest.fixture
def user() -> Any:
    return make_user("owner@example.com")


@pytest.fixture
def other_user() -> Any:
    return make_user("other@example.com")


@pytest.fixture
def api(user: Any) -> Api:
    client = Api()
    client.login(user.email)
    return client


@pytest.fixture
def other_api(other_user: Any) -> Api:
    client = Api()
    client.login(other_user.email)
    return client


@pytest.fixture
def gh(api: Api, user: Any) -> Api:
    """Drive and GitHub connected, repository seeded, publish settings saved."""
    connect_drive(api)
    connect_github(api)
    seed_default_repo(user.pk)
    save_settings(api)
    return api


# --- scenario ---------------------------------------------------------------------------------


def plan_of(api: Api, post: dict[str, Any], status: int = 200) -> dict[str, Any]:
    resp = api.post(f"{API}/posts/{post['id']}/deletion-plan")
    from tests.helpers import assert_matches

    body: dict[str, Any] = assert_matches(resp, "PostDeletionPlan.json", status)
    return body


def delete_request(post: dict[str, Any], plan: dict[str, Any], **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "POST_DELETE",
        "post_id": post["id"],
        "revision": plan["revision"],
        "confirm_token": plan["confirm_token"],
        "idempotency_key": str(uuid.uuid4()),
    }
    body.update(extra)
    return body


def trash(api: Api, post: dict[str, Any]) -> None:
    resp = api.delete(f"{API}/posts/{post['id']}")
    assert resp.status_code == 204, resp.content


def full_post(api: Api, user: Any, title: str = "삭제할 글") -> dict[str, Any]:
    """A post with an image, two reference links, a relation, a Drive original with a preserved
    version, one published copy on GitHub and a stored preview; not trashed yet."""
    post = create_post(api, title)
    exclusive = put_asset(api, "독점.png", png(2, 3, seed=1))
    shared = put_asset(api, "공유.png", png(2, 3, seed=2))
    save(api, post, with_asset_nodes(exclusive["id"], shared["id"]))
    other = create_post(api, "다른 글")
    save(api, other, with_asset_nodes(shared["id"]))
    for n in range(2):
        ref = api.post(
            f"{API}/references", {"type": "URL", "title": f"참고{n}", "url": f"https://r{n}.ex/"}
        )
        assert ref.status_code == 201, ref.content
        link = api.post(
            f"{API}/posts/{post['id']}/references", {"reference_id": body_of(ref)["id"]}
        )
        assert link.status_code == 204, link.content
    relate(api, post, other)
    run_jobs()  # asset uploads to Drive
    sync_now()
    publish_now(api, post)  # preview + GITHUB_PUBLISH (+ VERSION_PRESERVE)
    run_jobs()
    post["exclusive_asset"] = exclusive["id"]
    post["shared_asset"] = shared["id"]
    post["other_id"] = other["id"]
    return post


def finish_delete(api: Api, post: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Plan -> POST_DELETE (202) for a trashed post; returns the Job."""
    plan = plan_of(api, post)
    assert plan["confirm_token"], plan["blockers"]
    return submit(api, delete_request(post, plan, **extra))


def jobs_of_kind(kind: str, post_id: str | None = None) -> list[Job]:
    qs = Job.objects.filter(kind=kind)
    if post_id:
        qs = qs.filter(post_id=post_id)
    return list(qs.order_by("created_at"))


def job_json(api: Api, job_id: str) -> dict[str, Any]:
    resp = api.get(f"{API}/jobs/{job_id}")
    assert resp.status_code == 200, resp.content
    return dict(json.loads(resp.content))


__all__ = [
    "API",
    "Api",
    "delete_request",
    "finish_delete",
    "full_post",
    "gh",
    "isolated_registry",
    "job_json",
    "jobs_of_kind",
    "other_api",
    "other_user",
    "plan_of",
    "pytestmark",
    "run_jobs",
    "status_of",
    "submit",
    "trash",
    "unpublish_request",
    "user",
    "api",
    "doc_of",
]

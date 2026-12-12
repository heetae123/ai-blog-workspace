"""A07 test helpers: GitHub connection, settings, the publish driver and fake-GitHub assertions."""

from __future__ import annotations

import json
import urllib.parse
import uuid
from typing import Any

from apps.jobs.models import Job
from apps.publish.adapters import fake_github
from apps.publish.models import Publication
from tests.a03.helpers import Api, body_of, create_post, doc_of, save
from tests.a05.helpers import run_jobs
from tests.a06.helpers import png, put_asset, with_asset_nodes
from tests.helpers import assert_matches

API = "/api/v1"
GH_OWNER = "tester"
REPO = "blog"
BRANCH = "main"
POSTS_DIR = "posts"
ASSETS_DIR = "posts/assets"


def connect_github(api: Api, code: str | None = None) -> None:
    """Connect GitHub through the real (fake-provider) A10 OAuth flow."""
    started = api.post(f"{API}/auth/connections/github/start")
    assert started.status_code == 200, started.content
    parsed = urllib.parse.urlsplit(json.loads(started.content)["authorization_url"])
    query = dict(urllib.parse.parse_qsl(parsed.query))
    if code is not None:
        query["code"] = code
    landing = api.client.get(f"{parsed.path}?{urllib.parse.urlencode(query)}")
    assert landing.status_code == 302 and "connected=github" in landing["Location"], landing


def seed_default_repo(owner_id: Any, **kw: Any) -> None:
    kw.setdefault("private", False)
    kw.setdefault("default_branch", BRANCH)
    fake_github.seed_repository(owner_id, GH_OWNER, REPO, **kw)


def settings_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "owner": GH_OWNER,
        "repo": REPO,
        "branch": BRANCH,
        "posts_dir": POSTS_DIR,
        "assets_dir": ASSETS_DIR,
        "mode": "DIRECT",
    }
    body.update(overrides)
    return body


def save_settings(api: Api, **overrides: Any) -> dict[str, Any]:
    resp = api.put(f"{API}/publish/settings", settings_body(**overrides))
    body: dict[str, Any] = assert_matches(resp, "PublishSettings.json")
    return body


def post_with_image(api: Api, title: str = "발행 글", *, seed: int = 0) -> dict[str, Any]:
    """A post whose body shows one uploaded PNG; returns the post with ``asset_id``."""
    post = create_post(api, title)
    asset = put_asset(api, f"그림{seed}.png", png(2, 3, seed=seed))
    save(api, post, with_asset_nodes(asset["id"]))
    post["asset_id"] = asset["id"]
    return post


def text_post(api: Api, title: str = "발행 글", *texts: str) -> dict[str, Any]:
    post = create_post(api, title)
    save(api, post, doc_of(*(texts or ("본문입니다.",))))
    return post


def edit_text(api: Api, post: dict[str, Any], *texts: str) -> None:
    save(api, post, doc_of(*texts))


def new_preview(api: Api, post: dict[str, Any], status: int = 201) -> dict[str, Any]:
    resp = api.post(
        f"{API}/publish/previews", {"post_id": post["id"], "revision": post["revision"]}
    )
    body: dict[str, Any] = assert_matches(resp, "PublishPreview.json", status)
    return body


def publish_request(post: dict[str, Any], preview: dict[str, Any], **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "GITHUB_PUBLISH",
        "post_id": post["id"],
        "revision": preview["revision"],
        "destination_id": preview["destination"]["id"],
        "approved_preview_hash": preview["preview_hash"],
        "approved_asset_ids": preview["asset_ids"],
        "idempotency_key": str(uuid.uuid4()),
    }
    body.update(extra)
    return body


def submit(api: Api, body: dict[str, Any], status: int = 202) -> dict[str, Any]:
    resp = api.post(f"{API}/jobs", body)
    return assert_matches(resp, "Job.json", status)


def job_of(api: Api, job_id: str) -> dict[str, Any]:
    return assert_matches(api.get(f"{API}/jobs/{job_id}"), "Job.json")


def publish_now(api: Api, post: dict[str, Any], *, run: bool = True) -> dict[str, Any]:
    """Preview, approve, file the job and (by default) let the worker run it."""
    preview = new_preview(api, post)
    assert not preview["blocked"], preview["issues"]
    job = submit(api, publish_request(post, preview))
    if run:
        run_jobs()
        job = job_of(api, job["id"])
    return job


def unpublish_request(
    post: dict[str, Any], destination_id: str, paths: list[str], **extra: Any
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "GITHUB_UNPUBLISH",
        "post_id": post["id"],
        "destination_id": destination_id,
        "approved_paths": paths,
        "idempotency_key": str(uuid.uuid4()),
    }
    body.update(extra)
    return body


def status_of(api: Api, post: dict[str, Any], **params: Any) -> dict[str, Any]:
    resp = api.get(f"{API}/publish/status", post_id=post["id"], **params)
    return assert_matches(resp, "PublishStatus.json")


def refresh(api: Api, post: dict[str, Any], status: int = 200, **extra: Any) -> Any:
    resp = api.post(f"{API}/publish/status/refresh", {"post_id": post["id"], **extra})
    if status == 200:
        return assert_matches(resp, "PublishStatus.json")
    return resp


def post_head(api: Api, post: dict[str, Any]) -> dict[str, Any]:
    resp = api.get(f"{API}/posts/{post['id']}")
    assert resp.status_code == 200, resp.content
    return body_of(resp)


def repo_files(user: Any, branch: str = BRANCH) -> dict[str, bytes]:
    return fake_github.branch_files(user.pk, GH_OWNER, REPO, branch)


def repo_text(user: Any, path: str, branch: str = BRANCH) -> str:
    data = fake_github.read_file(user.pk, GH_OWNER, REPO, branch, path)
    assert data is not None, f"{path} is not on {branch}: {sorted(repo_files(user, branch))}"
    return data.decode("utf-8")


def pub_row(post: dict[str, Any]) -> Publication:
    return Publication.objects.get(post_id=post["id"])


def force_due(job_id: str) -> None:
    from django.utils import timezone

    Job.objects.filter(pk=job_id).update(next_attempt_at=timezone.now())

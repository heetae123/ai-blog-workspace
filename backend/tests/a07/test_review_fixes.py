"""A07 review fixes: stale retry (M1), shared assets at execution (M2), PR branch reuse (M3),
preview TTL (L3) and the directory regex (L2). Real worker, fake GitHub."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from django.utils import timezone

from apps.publish.adapters import fake_github
from apps.publish.models import PublishPreview
from tests.a03.helpers import Api, create_post, save
from tests.a05.helpers import run_jobs
from tests.a06.helpers import with_asset_nodes
from tests.a07.helpers import (
    API,
    GH_OWNER,
    REPO,
    edit_text,
    force_due,
    job_of,
    new_preview,
    post_with_image,
    publish_now,
    publish_request,
    refresh,
    repo_files,
    repo_text,
    save_settings,
    settings_body,
    status_of,
    submit,
    text_post,
    unpublish_request,
)
from tests.helpers import assert_error_body

pytestmark = pytest.mark.django_db(transaction=True)


def test_a07_r04_retry_of_a_failed_job_never_overwrites_a_newer_publish(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh, "글", "v1-body")
    preview1 = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "get_branch", "UNAVAILABLE", times=5)
    job1 = submit(gh, publish_request(post, preview1))
    for _ in range(5):
        run_jobs()
        job1 = job_of(gh, job1["id"])
        if job1["state"] == "FAILED":
            break
        force_due(job1["id"])
    assert job1["state"] == "FAILED"
    edit_text(gh, post, "v2-body")
    job2 = publish_now(gh, post)
    assert job2["state"] == "SUCCESS"
    path = status_of(gh, post)["path"]
    assert "v2-body" in repo_text(user, path)

    assert gh.post(f"{API}/jobs/{job1['id']}/retry").status_code in (200, 202)
    run_jobs()
    job1 = job_of(gh, job1["id"])
    assert job1["state"] == "FAILED"
    assert job1["error"]["code"] == "A07_PREVIEW_STALE"
    assert job1["error"]["details"]["reason"] == "REVISION_CHANGED"
    assert job1["error"]["retryable"] is False
    assert "v2-body" in repo_text(user, path) and "v1-body" not in repo_text(user, path)
    st = status_of(gh, post)
    assert st["published_revision"] == 2 and st["state"] == "PUBLISHED"


def test_a07_r04_an_approved_job_still_publishes_its_bytes_after_later_edits(
    gh: Api, user: Any
) -> None:
    """Guard for the M1 fix: only a *superseded* job is refused, not one the user edited past."""
    save_settings(gh)
    post = text_post(gh, "글", "approved-body")
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    edit_text(gh, post, "later-edit")
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert "approved-body" in repo_text(user, status_of(gh, post)["path"])


def test_a07_r06_unpublish_keeps_an_asset_a_pending_publish_needs(gh: Api, user: Any) -> None:
    save_settings(gh)
    a = post_with_image(gh, "A")
    assert publish_now(gh, a)["state"] == "SUCCESS"
    st = status_of(gh, a)
    assert len(st["removable_paths"]) == 2  # nobody else uses the image yet
    ja = submit(gh, unpublish_request(a, st["destination_id"], st["removable_paths"]))
    b = create_post(gh, "B")
    save(gh, b, with_asset_nodes(a["asset_id"]))
    pb = new_preview(gh, b)
    jb = submit(gh, publish_request(b, pb))  # accepted after A's approval, both still queued
    run_jobs()
    assert job_of(gh, ja["id"])["state"] == "SUCCESS"
    assert job_of(gh, jb["id"])["state"] == "SUCCESS"
    files = repo_files(user)
    for entry in pb["files"]:
        assert entry["path"] in files, entry["path"]
    assert status_of(gh, a)["path"] not in files  # A's own file is gone


def test_a07_r06_a_pending_publish_protects_the_asset_at_intake(gh: Api, user: Any) -> None:
    save_settings(gh)
    a = post_with_image(gh, "A")
    publish_now(gh, a)
    b = create_post(gh, "B")
    save(gh, b, with_asset_nodes(a["asset_id"]))
    submit(gh, publish_request(b, new_preview(gh, b)))  # queued, not run
    st = status_of(gh, a)
    assert st["removable_paths"] == [st["path"]]


def test_a07_r03_republish_same_revision_after_pr_unpublish(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    assert publish_now(gh, post)["state"] == "SUCCESS"
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    st = refresh(gh, post)
    assert st["state"] == "PUBLISHED"
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 2)
    assert refresh(gh, post)["state"] == "UNPUBLISHED" and repo_files(user) == {}

    job = submit(gh, publish_request(post, new_preview(gh, post)))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "SUCCESS", job.get("error")
    pulls = fake_github.pulls_of(user.pk, GH_OWNER, REPO)
    assert [p["number"] for p in pulls] == [1, 2, 3]
    assert pulls[2]["state"] == "open" and pulls[2]["head"] != pulls[0]["head"]
    assert pulls[2]["head"].startswith(pulls[0]["head"])
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 3)
    assert refresh(gh, post)["state"] == "PUBLISHED" and len(repo_files(user)) == 1

    # A second unpublish with the very same path set also gets a fresh branch and PR.
    st = status_of(gh, post)
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 4)
    assert refresh(gh, post)["state"] == "UNPUBLISHED" and repo_files(user) == {}


def test_a07_r03_retry_still_finds_its_own_open_pr(gh: Api, user: Any) -> None:
    """The suffix rule must not break idempotence: an OPEN PR on the branch is reused."""
    save_settings(gh, mode="PR")
    post = text_post(gh)
    job = publish_now(gh, post)
    assert job["state"] == "SUCCESS"
    assert gh.post(f"{API}/jobs/{job['id']}/retry").status_code in (200, 202, 409)
    run_jobs()
    assert len(fake_github.pulls_of(user.pk, GH_OWNER, REPO)) == 1


def test_a07_r04_an_expired_preview_is_refused_even_if_a_job_was_bound(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    PublishPreview.objects.filter(post_id=post["id"]).update(
        job_id="00000000-0000-0000-0000-000000000001",
        expires_at=timezone.now() - timedelta(minutes=1),
    )
    resp = gh.post(f"{API}/jobs", publish_request(post, preview))
    err = assert_error_body(resp, "A07_PREVIEW_STALE", 409)
    assert err["details"]["reason"] == "EXPIRED"
    assert pub_row_count() == 0


def pub_row_count() -> int:
    from apps.publish.models import Publication

    return Publication.objects.count()


@pytest.mark.parametrize("field", ["posts_dir", "assets_dir"])
def test_a07_r01_directory_with_a_trailing_newline_is_rejected(gh: Api, field: str) -> None:
    resp = gh.put(f"{API}/publish/settings", settings_body(**{field: "assets\n"}))
    assert resp.status_code == 422, resp.content
    assert field in resp.content.decode()

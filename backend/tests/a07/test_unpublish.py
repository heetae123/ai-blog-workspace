"""A07-R06: unpublishing with approved paths, shared assets, deleted posts and outside edits."""

from __future__ import annotations

import uuid
from typing import Any

from apps.posts.models import Post
from apps.publish.adapters import fake_github
from apps.publish.models import PublishEvent
from tests.a03.helpers import Api, create_post, save
from tests.a05.helpers import resolve, run_jobs
from tests.a06.helpers import with_asset_nodes
from tests.a07.helpers import (
    API,
    BRANCH,
    GH_OWNER,
    REPO,
    force_due,
    job_of,
    post_head,
    post_with_image,
    pub_row,
    publish_now,
    refresh,
    repo_files,
    repo_text,
    save_settings,
    status_of,
    submit,
    text_post,
    unpublish_request,
)
from tests.helpers import assert_error_body, assert_matches


def commits(user: Any) -> list[str]:
    return fake_github.commit_messages(user.pk, GH_OWNER, REPO, BRANCH)


def test_a07_r06_unpublish_removes_only_the_approved_paths(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = post_with_image(gh, "철회 글")
    publish_now(gh, post)
    st = status_of(gh, post)
    assert len(st["removable_paths"]) == 2 and st["path"] in st["removable_paths"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {"README.md": b"keep me\n"})
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    assert job["kind"] == "GITHUB_UNPUBLISH" and "revision" not in job
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "SUCCESS"
    assert [s["name"] for s in job["steps"]] == ["check_remote", "commit", "verify", "record"]
    assert sorted(repo_files(user)) == ["README.md"]
    assert commits(user)[0] == f'docs(post): unpublish "철회 글"\n\npost_id: {post["id"]}'
    after = status_of(gh, post)
    assert after["state"] == "UNPUBLISHED" and after["operation"] == "UNPUBLISH"
    assert after["published_revision"] is None and after["removable_paths"] == []
    assert after["outdated"] is False and after["path"] == st["path"]
    assert post_head(gh, post)["published_revision"] is None
    events = PublishEvent.objects.order_by("created_at", "id")
    assert [e.outcome for e in events] == ["PUBLISHED", "UNPUBLISHED"]
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["counts"]["unpublished"] == 1 and summary["counts"]["published_current"] == 0


def test_a07_r06_stale_or_missing_approvals_are_rejected(
    gh: Api, other_api: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    dest = save_settings(gh)["active"]["id"]
    never = assert_error_body(
        gh.post(f"{API}/jobs", unpublish_request(post, dest, ["posts/x.md"])),
        "A07_NOT_PUBLISHED",
        409,
    )
    assert never["retryable"] is False
    publish_now(gh, post)
    st = status_of(gh, post)
    stale = assert_error_body(
        gh.post(f"{API}/jobs", unpublish_request(post, dest, [st["path"], "other/file.md"])),
        "A07_UNPUBLISH_PATHS_STALE",
        409,
    )
    assert stale["details"]["paths"] == st["removable_paths"]
    assert_error_body(
        gh.post(f"{API}/jobs", unpublish_request(post, dest, [])), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        gh.post(f"{API}/jobs", unpublish_request(post, str(uuid.uuid4()), st["removable_paths"])),
        "A07_NOT_PUBLISHED",
        409,
    )
    assert_error_body(
        other_api.post(f"{API}/jobs", unpublish_request(post, dest, st["removable_paths"])),
        "A07_NOT_PUBLISHED",
        409,
    )
    assert st["path"] in repo_files(user)


def test_a07_r06_assets_shared_with_another_post_are_kept(gh: Api, user: Any) -> None:
    save_settings(gh)
    first = post_with_image(gh, "첫 글")
    asset_id = first["asset_id"]
    second = create_post(gh, "둘째 글")
    save(gh, second, with_asset_nodes(asset_id))
    publish_now(gh, first)
    publish_now(gh, second)
    a, b = status_of(gh, first), status_of(gh, second)
    asset_path = pub_row(first).assets[0]["path"]
    # While both are published the shared image is protected for each of them.
    assert a["removable_paths"] == [a["path"]] and b["removable_paths"] == [b["path"]]
    job = submit(gh, unpublish_request(first, a["destination_id"], a["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert asset_path in repo_files(user) and b["path"] in repo_files(user)
    assert a["path"] not in repo_files(user)
    # Once the last user goes, the image goes with it.
    b = status_of(gh, second)
    assert sorted(b["removable_paths"]) == sorted([b["path"], asset_path])
    submit(gh, unpublish_request(second, b["destination_id"], b["removable_paths"]))
    run_jobs()
    assert repo_files(user) == {}


def test_a07_r06_unpublish_after_the_post_was_deleted_for_good(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh, "영구 삭제될 글")
    publish_now(gh, post)
    st = status_of(gh, post)
    assert gh.delete(f"{API}/posts/{post['id']}").status_code == 204
    Post.objects.filter(pk=post["id"]).delete()  # what POST_DELETE's purge_local does
    tomb = status_of(gh, post)
    assert tomb["post_exists"] is False and tomb["title"] == "영구 삭제될 글"
    assert tomb["state"] == "PUBLISHED" and tomb["outdated"] is False
    assert tomb["removable_paths"] == st["removable_paths"]
    assert refresh(gh, post)["post_exists"] is False
    history = assert_matches(
        gh.get(f"{API}/publish/history", post_id=post["id"]), "PublishEventPage.json"
    )
    assert [e["outcome"] for e in history["items"]] == ["PUBLISHED"]
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert repo_files(user) == {}
    assert status_of(gh, post)["state"] == "UNPUBLISHED"
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["counts"]["published_current"] == 0 and summary["counts"]["unpublished"] == 1


def test_a07_r06_a_file_edited_outside_needs_a_decision_before_it_is_deleted(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    st = status_of(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {st["path"]: b"hand edited\n"})
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "REVIEW_REQUIRED" and job["review"]["reason"] == "EXTERNAL_MODIFIED"
    assert job["review"]["options"] == ["KEEP_MINE", "ABORT"]
    assert job["review"]["details"]["operation"] == "UNPUBLISH"
    assert job["review"]["details"]["preview_id"] is None
    assert repo_text(user, st["path"]) == "hand edited\n"
    resolve(gh, job["id"], "ABORT")
    assert status_of(gh, post)["state"] == "PUBLISHED"
    job2 = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    resolve(gh, job2["id"], "KEEP_MINE")
    run_jobs()
    assert job_of(gh, job2["id"])["state"] == "SUCCESS" and repo_files(user) == {}


def test_a07_r06_already_deleted_files_need_no_commit(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    st = status_of(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {st["path"]: None})
    before = commits(user)
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert commits(user) == before  # nothing new to commit
    assert status_of(gh, post)["state"] == "UNPUBLISHED"


def test_a07_r06_unpublish_retries_after_a_failure(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    st = status_of(gh, post)
    fake_github.inject_fault(user.pk, "update_branch", "LOST_RESPONSE")
    job = submit(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "RETRYING" and status_of(gh, post)["state"] == "PUBLISHING"
    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert len([m for m in commits(user) if "unpublish" in m]) == 1


def test_a07_r06_a_file_removed_on_github_is_noticed_by_refresh(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    st = status_of(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {st["path"]: None})
    assert status_of(gh, post)["state"] == "PUBLISHED"  # status reads the database only
    after = refresh(gh, post)
    assert after["state"] == "UNPUBLISHED" and after["remote_state"] == "MISSING"
    assert after["published_revision"] is None and post_head(gh, post)["published_revision"] is None
    assert PublishEvent.objects.filter(outcome="EXTERNAL_REMOVED").count() == 1
    # The post can be published again, to the same path.
    publish_now(gh, post)
    again = status_of(gh, post)
    assert again["state"] == "PUBLISHED" and again["path"] == st["path"]
    assert again["remote_state"] == "IN_SYNC"


def test_a07_r06_an_outside_edit_is_flagged_once_and_cleared_by_the_next_publish(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    path = status_of(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: b"outside\n"})
    assert refresh(gh, post)["remote_state"] == "MODIFIED"
    assert refresh(gh, post)["remote_state"] == "MODIFIED"
    assert PublishEvent.objects.filter(outcome="EXTERNAL_MODIFIED").count() == 1
    assert status_of(gh, post)["state"] == "PUBLISHED"
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: None})
    assert refresh(gh, post)["state"] == "UNPUBLISHED"

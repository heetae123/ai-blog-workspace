"""A07-R02/R04/R06: DIRECT publishing end to end (HTTP + the real worker + fake GitHub)."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Any

from django.utils import timezone

from apps.jobs.models import Job
from apps.publish.adapters import fake_github
from apps.publish.models import Publication, PublishEvent, PublishPreview
from tests.a03.helpers import Api
from tests.a05.helpers import connect_drive, resolve, run_jobs
from tests.a07.helpers import (
    API,
    BRANCH,
    GH_OWNER,
    REPO,
    edit_text,
    force_due,
    job_of,
    new_preview,
    post_head,
    post_with_image,
    publish_now,
    publish_request,
    repo_files,
    repo_text,
    save_settings,
    status_of,
    submit,
    text_post,
)
from tests.helpers import assert_error_body, assert_matches


def messages(user: Any, branch: str = BRANCH) -> list[str]:
    return fake_github.commit_messages(user.pk, GH_OWNER, REPO, branch)


def publish_commits(user: Any) -> list[str]:
    return [m for m in messages(user) if m.startswith("docs(post): publish")]


def test_a07_r02_publishes_post_and_image_in_one_commit(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = post_with_image(gh, "그림 글")
    preview = new_preview(gh, post)
    job = submit(gh, publish_request(post, preview))
    assert job["state"] == "PENDING" and job["kind"] == "GITHUB_PUBLISH"
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "SUCCESS", job
    assert [s["name"] for s in job["steps"]] == [
        "load_preview",
        "check_remote",
        "upload_blobs",
        "commit",
        "verify",
        "record",
    ]
    files = repo_files(user)
    asset = next(f for f in preview["files"] if f["kind"] == "ASSET")
    assert sorted(files) == sorted(f["path"] for f in preview["files"])
    assert files[preview["path"]].decode() == preview["markdown"]
    assert len(files[asset["path"]]) == asset["size"]
    assert len(messages(user)) == 2  # the seed commit and exactly one publish commit
    assert (
        messages(user)[0]
        == f'docs(post): publish "그림 글" (r{post["revision"]})\n\npost_id: {post["id"]}'
    )
    st = status_of(gh, post)
    assert st["state"] == "PUBLISHED" and st["operation"] == "PUBLISH"
    assert st["published_revision"] == post["revision"] and st["outdated"] is False
    assert st["path"] == preview["path"] and st["file_url"] == preview["file_url"]
    assert len(st["commit_sha"]) == 40 and st["remote_state"] == "IN_SYNC"
    assert st["removable_paths"] == sorted(f["path"] for f in preview["files"])
    assert st["deployment_state"] == "NOT_APPLICABLE" and st["job_id"] == job["id"]
    assert post_head(gh, post)["published_revision"] == post["revision"]
    assert job["error"] is None if "error" in job else True


def test_a07_r02_history_and_summary_follow_the_publication(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh, "이력 글")
    publish_now(gh, post)
    history = assert_matches(
        gh.get(f"{API}/publish/history", post_id=post["id"]), "PublishEventPage.json"
    )
    (event,) = history["items"]
    assert event["outcome"] == "PUBLISHED" and event["operation"] == "PUBLISH"
    assert event["title"] == "이력 글" and event["revision"] == post["revision"]
    assert event["destination_label"] == f"{GH_OWNER}/{REPO}@{BRANCH}" and event["job_id"]
    assert len(event["commit_sha"]) == 40 and event["error_code"] is None
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["connection_status"] == "CONNECTED" and summary["destination"]["repo"] == REPO
    assert (
        summary["counts"]["published_current"] == 1 and summary["counts"]["published_outdated"] == 0
    )
    assert [e["outcome"] for e in summary["recent"]] == ["PUBLISHED"]
    edit_text(gh, post, "수정됨")
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert (
        summary["counts"]["published_current"] == 0 and summary["counts"]["published_outdated"] == 1
    )


def test_a07_r06_edits_stay_private_until_republished_and_the_path_is_kept(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh, "처음 제목", "원래 본문")
    publish_now(gh, post)
    first = status_of(gh, post)
    old_text = repo_text(user, first["path"])
    edit_text(gh, post, "고친 본문")
    resp = gh.patch(
        f"{API}/posts/{post['id']}",
        {"title": "완전히 새 제목", "slug": "brand-new-slug", "base_revision": post["revision"]},
    )
    post["revision"] = assert_matches(resp, "Post.json")["revision"]
    assert repo_text(user, first["path"]) == old_text  # nothing unpublished leaks
    st = status_of(gh, post)
    assert st["outdated"] is True and st["state"] == "PUBLISHED"
    assert st["published_revision"] == first["published_revision"] < post["revision"]
    preview = new_preview(gh, post)
    assert preview["path"] == first["path"] and preview["action"] == "UPDATE"
    assert [f["change"] for f in preview["files"]] == ["MODIFY"]
    assert publish_now(gh, post)["state"] == "SUCCESS"
    files = repo_files(user)
    assert sorted(files) == [first["path"]]  # no second file under the new slug or title
    assert "고친 본문" in files[first["path"]].decode()
    assert 'title: "완전히 새 제목"' in files[first["path"]].decode()
    after = status_of(gh, post)
    assert after["outdated"] is False and after["published_revision"] == post["revision"]
    assert len(publish_commits(user)) == 2


def test_a07_r04_the_approved_bytes_are_published_even_if_the_post_changes_later(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh, "승인 글", "승인한 본문")
    approved_revision = post["revision"]
    preview = new_preview(gh, post)
    job = submit(gh, publish_request(post, preview))
    edit_text(gh, post, "승인 뒤에 쓴 본문")  # before the worker looks at the job
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    text = repo_text(user, preview["path"])
    assert "승인한 본문" in text and "승인 뒤에" not in text
    st = status_of(gh, post)
    assert st["published_revision"] == approved_revision and st["outdated"] is True
    assert post_head(gh, post)["published_revision"] == approved_revision


def test_a07_r04_stale_previews_are_rejected_with_the_reason(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)

    def reason(body: dict[str, Any]) -> str:
        err = assert_error_body(gh.post(f"{API}/jobs", body), "A07_PREVIEW_STALE", 409)
        return str(err["details"]["reason"])

    assert (
        reason({**publish_request(post, preview), "approved_preview_hash": "a" * 64}) == "NOT_FOUND"
    )
    assert (
        reason({**publish_request(post, preview), "destination_id": str(uuid.uuid4())})
        == "NOT_FOUND"
    )
    assert (
        reason({**publish_request(post, preview), "approved_asset_ids": [str(uuid.uuid4())]})
        == "ASSETS_CHANGED"
    )
    PublishPreview.objects.filter(pk=preview["id"]).update(
        expires_at=timezone.now() - timedelta(seconds=1)
    )
    assert reason(publish_request(post, preview)) == "EXPIRED"
    PublishPreview.objects.filter(pk=preview["id"]).update(
        expires_at=timezone.now() + timedelta(hours=1)
    )
    PublishPreview.objects.filter(pk=preview["id"]).update(converter_version="0.0.1+schema.1")
    assert reason(publish_request(post, preview)) == "CONVERTER_CHANGED"
    PublishPreview.objects.filter(pk=preview["id"]).update(
        converter_version=preview["converter_version"]
    )
    save_settings(gh, mode="PR")
    assert reason(publish_request(post, preview)) == "DESTINATION_CHANGED"
    save_settings(gh, mode="DIRECT")
    fake_github.seed_repository(user.pk, GH_OWNER, "second", private=False, default_branch="main")
    save_settings(gh, repo="second")
    assert reason(publish_request(post, preview)) == "DESTINATION_CHANGED"
    save_settings(gh)
    edit_text(gh, post, "새 본문")
    assert reason(publish_request(post, preview)) == "REVISION_CHANGED"
    assert Job.objects.filter(kind="GITHUB_PUBLISH").count() == 0
    assert repo_files(user) == {}


def test_a07_r04_publishing_needs_the_post_to_be_the_callers_and_not_trashed(
    gh: Api, other_api: Api
) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    assert_error_body(
        other_api.post(f"{API}/jobs", publish_request(post, preview)), "NOT_FOUND", 404
    )
    assert gh.delete(f"{API}/posts/{post['id']}").status_code == 204
    assert_error_body(
        gh.post(f"{API}/jobs", publish_request(post, preview)), "A03_POST_TRASHED", 409
    )


def test_a07_r04_job_request_is_idempotent(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    body = publish_request(post, preview)
    first = submit(gh, body)
    second = submit(gh, body)
    assert first["id"] == second["id"]
    run_jobs()
    assert len(publish_commits(user)) == 1
    assert_error_body(
        gh.post(f"{API}/jobs", {**body, "approved_asset_ids": [str(uuid.uuid4())]}),
        "DUPLICATE_REQUEST",
        409,
    )


def test_a07_r04_the_published_version_is_preserved_when_drive_is_connected(gh: Api) -> None:
    connect_drive(gh)
    save_settings(gh)
    post = text_post(gh, "보존 글")
    revision = post["revision"]
    job = publish_now(gh, post)
    assert job["state"] == "SUCCESS"
    assert status_of(gh, post)["version_preserved"] is True
    assert Job.objects.filter(
        kind="VERSION_PRESERVE", post_id=post["id"], revision=revision
    ).exists()
    run_jobs()
    versions = assert_matches(gh.get(f"{API}/posts/{post['id']}/versions"), "VersionPage.json")
    assert any("PUBLISHED" in v["labels"] and v["revision"] == revision for v in versions["items"])


def test_a07_r04_publishing_does_not_depend_on_drive(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    assert publish_now(gh, post)["state"] == "SUCCESS"
    assert status_of(gh, post)["version_preserved"] is False
    assert not Job.objects.filter(kind="VERSION_PRESERVE").exists()


def test_a07_r02_a_file_changed_outside_needs_a_decision_and_keep_mine_writes_on_top(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh, "외부 수정", "처음")
    publish_now(gh, post)
    path = status_of(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: b"edited on github\n"})
    edit_text(gh, post, "다시 쓴 본문")
    preview = new_preview(gh, post)
    codes = {i["code"]: i["severity"] for i in preview["issues"]}
    assert codes["A07_REMOTE_MODIFIED"] == "WARNING"
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "REVIEW_REQUIRED"
    review = job["review"]
    assert review["reason"] == "EXTERNAL_MODIFIED" and review["options"] == ["KEEP_MINE", "ABORT"]
    details = review["details"]
    assert details["target"] == "POST_FILE" and details["path"] == path
    assert details["remote_state"] == "MODIFIED" and details["operation"] == "PUBLISH"
    assert details["preview_id"] == preview["id"] and details["destination_label"].endswith(
        f"@{BRANCH}"
    )
    assert details["expected_blob_sha"] != details["remote_blob_sha"] != details["new_blob_sha"]
    assert details["remote_size_bytes"] == len(b"edited on github\n")
    assert status_of(gh, post)["state"] == "REVIEW_REQUIRED"
    assert repo_text(user, path) == "edited on github\n"  # nothing was touched
    # The comparison screen reads the remote file.
    remote = assert_matches(
        gh.get(f"{API}/publish/remote", post_id=post["id"]), "PublishRemoteFile.json"
    )
    assert remote["state"] == "PRESENT" and remote["content"] == "edited on github\n"
    assert remote["matches_published"] is False and remote["path"] == path
    assert remote["blob_sha"] == details["remote_blob_sha"]
    assert resolve(gh, job["id"], "ACCEPT_REMOTE").status_code == 422
    assert resolve(gh, job["id"], "KEEP_MINE").status_code == 202
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert repo_text(user, path) == preview["markdown"]
    assert "edited on github" not in repo_text(user, path)
    # History keeps the outside commit: nothing was force-pushed over it.
    assert "external change" in messages(user)
    assert status_of(gh, post)["state"] == "PUBLISHED"
    assert status_of(gh, post)["remote_state"] == "IN_SYNC"


def test_a07_r02_abort_leaves_the_branch_and_the_old_state_alone(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    path = status_of(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: b"theirs\n"})
    edit_text(gh, post, "내 새 본문")
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "REVIEW_REQUIRED"
    assert resolve(gh, job["id"], "ABORT").status_code == 202
    assert job_of(gh, job["id"])["state"] == "CANCELLED"
    assert repo_text(user, path) == "theirs\n"
    st = status_of(gh, post)
    assert st["state"] == "PUBLISHED" and st["operation"] == "PUBLISH"
    outcomes = [e.outcome for e in PublishEvent.objects.order_by("created_at")]
    assert outcomes == ["PUBLISHED", "CANCELLED"]
    assert not PublishPreview.objects.exists()


def test_a07_r02_a_file_deleted_outside_can_be_written_again(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    path = status_of(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: None})
    edit_text(gh, post, "삭제된 뒤의 본문")
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["review"]["reason"] == "EXTERNAL_DELETED" and job["review"]["options"] == [
        "KEEP_MINE",
        "ABORT",
    ]
    assert job["review"]["details"]["remote_state"] == "MISSING"
    remote = assert_matches(
        gh.get(f"{API}/publish/remote", post_id=post["id"]), "PublishRemoteFile.json"
    )
    assert (
        remote["state"] == "MISSING"
        and remote["content"] is None
        and remote["matches_published"] is None
    )
    resolve(gh, job["id"], "KEEP_MINE")
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert "삭제된 뒤의 본문" in repo_text(user, path)


def test_a07_r02_a_file_that_appears_after_the_preview_is_a_conflict(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {preview["path"]: b"surprise\n"})
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "REVIEW_REQUIRED" and job["review"]["reason"] == "CONFLICT"
    assert job["review"]["details"]["remote_state"] == "OCCUPIED"
    assert repo_text(user, preview["path"]) == "surprise\n"
    resolve(gh, job["id"], "KEEP_MINE")
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert repo_text(user, preview["path"]) == preview["markdown"]


def test_a07_r02_a_changed_remote_after_the_review_asks_again(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {preview["path"]: b"one\n"})
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    first_token = job_of(gh, job["id"])["review"]["token"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {preview["path"]: b"two\n"})
    resolve(gh, job["id"], "KEEP_MINE")
    run_jobs()
    again = job_of(gh, job["id"])
    assert again["state"] == "REVIEW_REQUIRED" and again["review"]["token"] != first_token
    assert repo_text(user, preview["path"]) == "two\n"


def test_a07_r02_a_moving_branch_is_retried_without_a_duplicate_commit(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    fake_github.inject_fault(user.pk, "update_branch", "CONFLICT", times=2)
    job = publish_now(gh, post)
    assert job["state"] == "SUCCESS", job
    assert len(publish_commits(user)) == 1


def test_a07_r02_a_branch_that_keeps_moving_ends_in_a_retry(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    fake_github.inject_fault(user.pk, "update_branch", "CONFLICT", times=3)
    job = publish_now(gh, post)
    assert job["state"] == "RETRYING" and job["error"]["code"] == "A07_BRANCH_MOVED"
    assert job["error"]["retryable"] is True and repo_files(user) == {}
    assert status_of(gh, post)["state"] == "PUBLISHING"
    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert len(publish_commits(user)) == 1


def test_a07_r04_a_lost_response_does_not_make_a_second_commit(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    fake_github.inject_fault(user.pk, "update_branch", "LOST_RESPONSE")
    job = publish_now(gh, post)
    assert job["state"] == "RETRYING" and job["error"]["code"] == "EXTERNAL_SERVICE_ERROR"
    assert len(publish_commits(user)) == 1  # the commit did land
    force_due(job["id"])
    run_jobs()
    done = job_of(gh, job["id"])
    assert done["state"] == "SUCCESS" and done["attempt"] == 2
    assert len(publish_commits(user)) == 1
    st = status_of(gh, post)
    assert st["state"] == "PUBLISHED" and st["commit_sha"] == fake_github.branch_head(
        user.pk, GH_OWNER, REPO, BRANCH
    )
    assert PublishEvent.objects.filter(outcome="PUBLISHED").count() == 1


def test_a07_r04_rate_limits_wait_for_retry_after_and_report_the_connection(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    fake_github.set_option(user.pk, "retry_after", 120)
    fake_github.inject_fault(user.pk, "create_blob", "RATE_LIMIT")
    before = timezone.now()
    job = publish_now(gh, post)
    assert job["state"] == "RETRYING" and job["error"]["code"] == "RATE_LIMITED"
    assert job["error"]["details"]["retry_after_seconds"] == 120
    waited = datetime.fromisoformat(job["next_attempt_at"]) - before
    assert waited >= timedelta(seconds=119)
    health = assert_matches(gh.get(f"{API}/auth/connections"), "ConnectionPage.json")
    assert next(c for c in health["items"] if c["provider"] == "GITHUB")["status"] == "ERROR"
    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    health = assert_matches(gh.get(f"{API}/auth/connections"), "ConnectionPage.json")
    assert next(c for c in health["items"] if c["provider"] == "GITHUB")["status"] == "CONNECTED"


def test_a07_r04_outages_and_timeouts_retry_then_succeed(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "get_branch", "UNAVAILABLE")
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "RETRYING" and job["error"]["code"] == "EXTERNAL_SERVICE_ERROR"
    fake_github.inject_fault(user.pk, "get_branch", "TIMEOUT")
    force_due(job["id"])
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "RETRYING" and job["error"]["code"] == "A07_GITHUB_API_TIMEOUT"
    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert len(publish_commits(user)) == 1


def test_a07_r04_a_failed_publish_leaves_the_existing_publication_intact(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh, "기존 글", "기존 본문")
    publish_now(gh, post)
    before = status_of(gh, post)
    old_head = fake_github.branch_head(user.pk, GH_OWNER, REPO, BRANCH)
    edit_text(gh, post, "새 본문")
    preview = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "get_branch", "UNAVAILABLE", times=5)
    job = submit(gh, publish_request(post, preview))
    for _ in range(5):
        run_jobs()
        job = job_of(gh, job["id"])
        if job["state"] == "FAILED":
            break
        force_due(job["id"])
    assert job["state"] == "FAILED" and job["attempt"] == 5
    assert job["error"]["code"] == "EXTERNAL_SERVICE_ERROR" and job["retryable"] is True
    after = status_of(gh, post)
    assert (
        after["state"] == "FAILED" and after["published_revision"] == before["published_revision"]
    )
    assert after["commit_sha"] == before["commit_sha"] and after["path"] == before["path"]
    assert fake_github.branch_head(user.pk, GH_OWNER, REPO, BRANCH) == old_head
    assert "기존 본문" in repo_text(user, before["path"])
    assert post_head(gh, post)["published_revision"] == before["published_revision"]
    health = assert_matches(gh.get(f"{API}/auth/connections"), "ConnectionPage.json")
    assert next(c for c in health["items"] if c["provider"] == "GITHUB")["status"] == "ERROR"
    assert PublishEvent.objects.filter(
        outcome="FAILED", error_code="EXTERNAL_SERVICE_ERROR"
    ).exists()
    # The user can retry the failed job once GitHub is back; the stored preview is still there.
    fake_github.clear_faults(user.pk)
    assert gh.post(f"{API}/jobs/{job['id']}/retry").status_code == 202
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert "새 본문" in repo_text(user, before["path"])


def test_a07_r04_a_rejected_token_fails_the_job_and_asks_for_reconnection(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "get_branch", "AUTH")
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "FAILED" and job["error"]["code"] == "A10_CONNECTION_REAUTH_REQUIRED"
    assert repo_files(user) == {}
    settings_body = assert_matches(gh.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert settings_body["connection_status"] == "REAUTH_REQUIRED"
    assert_error_body(
        gh.post(f"{API}/publish/previews", {"post_id": post["id"], "revision": post["revision"]}),
        "A10_CONNECTION_REAUTH_REQUIRED",
        409,
    )
    assert status_of(gh, post)["state"] == "FAILED"
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["connection_status"] == "REAUTH_REQUIRED" and summary["counts"]["failed"] == 1


def test_a07_r04_a_permission_change_asks_the_user(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    fake_github.inject_fault(user.pk, "create_blob", "FORBIDDEN")
    job = publish_now(gh, post)
    assert job["state"] == "REVIEW_REQUIRED" and job["review"]["reason"] == "PERMISSION_CHANGED"
    assert job["review"]["options"] == ["RETRY", "ABORT"]
    assert resolve(gh, job["id"], "RETRY").status_code == 202
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"


def test_a07_r04_a_protected_branch_fails_with_pr_advice_and_pr_mode_still_works(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    fake_github.protect_branch(user.pk, GH_OWNER, REPO, BRANCH)
    post = text_post(gh)
    job = publish_now(gh, post)
    assert job["state"] == "FAILED" and job["error"]["code"] == "A07_BRANCH_PROTECTED"
    assert job["retryable"] is True  # the user may retry after switching to PR mode
    assert repo_files(user) == {}
    save_settings(gh, mode="PR")
    again = publish_now(gh, post)
    assert again["state"] == "SUCCESS" and status_of(gh, post)["state"] == "PR_OPEN"


def test_a07_r04_a_vanished_destination_fails_cleanly(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.remove_branch(user.pk, GH_OWNER, REPO, BRANCH)
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "FAILED" and job["error"]["code"] == "A07_DESTINATION_UNAVAILABLE"
    assert_error_body(
        gh.post(f"{API}/publish/previews", {"post_id": post["id"], "revision": post["revision"]}),
        "A07_NOT_CONFIGURED",
        409,
    )


def test_a07_r04_cancelling_before_the_run_restores_the_previous_state(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    before = status_of(gh, post)
    edit_text(gh, post, "취소될 본문")
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    assert status_of(gh, post)["state"] == "PUBLISHING"
    assert gh.post(f"{API}/jobs/{job['id']}/cancel").status_code == 200
    run_jobs()
    after = status_of(gh, post)
    assert (
        after["state"] == "PUBLISHED"
        and after["published_revision"] == before["published_revision"]
    )
    assert len(publish_commits(user)) == 1 and not PublishPreview.objects.exists()
    assert PublishEvent.objects.filter(outcome="CANCELLED").count() == 1


def test_a07_r04_cancelling_a_first_publish_leaves_no_record(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    gh.post(f"{API}/jobs/{job['id']}/cancel")
    st = status_of(gh, post)
    assert st["state"] == "NOT_PUBLISHED" and st["path"] is None
    assert Publication.objects.get(post_id=post["id"]).state == "NOT_PUBLISHED"


def test_a07_r04_status_agrees_with_a_job_that_the_listener_did_not_see(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    Job.objects.filter(pk=job["id"]).update(state="FAILED", finished_at=timezone.now())
    assert Publication.objects.get(post_id=post["id"]).state == "PUBLISHING"
    assert status_of(gh, post)["state"] == "FAILED"  # 17.7: reconciled at read time
    Job.objects.filter(pk=job["id"]).delete()
    Publication.objects.filter(post_id=post["id"]).update(state="PUBLISHING")
    assert status_of(gh, post)["state"] == "FAILED"  # the job is gone: nothing is running

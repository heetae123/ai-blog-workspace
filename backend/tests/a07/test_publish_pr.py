"""A07-R03: pull-request publishing, PR state tracking and refresh (17.6, 17.7)."""

from __future__ import annotations

import uuid
from typing import Any

from apps.publish.adapters import fake_github
from apps.publish.models import Publication, PublishEvent
from tests.a03.helpers import Api
from tests.a05.helpers import run_jobs
from tests.a07.helpers import (
    API,
    BRANCH,
    GH_OWNER,
    REPO,
    edit_text,
    job_of,
    new_preview,
    post_head,
    post_with_image,
    publish_now,
    publish_request,
    refresh,
    repo_files,
    save_settings,
    status_of,
    submit,
    text_post,
)
from tests.helpers import assert_error_body, assert_matches


def pulls(user: Any) -> list[dict[str, Any]]:
    return fake_github.pulls_of(user.pk, GH_OWNER, REPO)


def test_a07_r03_pr_mode_opens_a_pull_request_and_is_not_published(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = post_with_image(gh, "PR 글")
    preview = new_preview(gh, post)
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "SUCCESS"
    st = status_of(gh, post)
    assert st["state"] == "PR_OPEN" and st["operation"] == "PUBLISH" and st["pr_state"] == "OPEN"
    assert st["pr_number"] == 1 and st["pr_url"] == f"https://github.com/{GH_OWNER}/{REPO}/pull/1"
    assert st["published_revision"] is None and st["outdated"] is False
    assert post_head(gh, post)["published_revision"] is None  # PR_OPEN is not published
    assert repo_files(user) == {}  # the target branch is untouched
    (pr,) = pulls(user)
    expected_branch = (
        f"aibw/publish/{post['id'][:8]}-r{post['revision']}-{preview['preview_hash'][:8]}"
    )
    assert pr["head"] == expected_branch and pr["base"] == BRANCH and pr["state"] == "open"
    assert pr["title"] == f'docs(post): publish "PR 글" (r{post["revision"]})'
    assert preview["path"] in pr["body"] and "post_id" not in pr["body"]
    assert sorted(fake_github.branch_files(user.pk, GH_OWNER, REPO, expected_branch)) == sorted(
        f["path"] for f in preview["files"]
    )
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["counts"]["pr_open"] == 1 and summary["counts"]["published_current"] == 0
    (event,) = assert_matches(gh.get(f"{API}/publish/history"), "PublishEventPage.json")["items"]
    assert event["outcome"] == "PR_OPENED" and event["pr_number"] == 1
    assert event["pr_url"].endswith("/pull/1")


def test_a07_r03_retries_find_the_same_branch_and_pull_request(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "create_pull_request", "LOST_RESPONSE")
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "RETRYING" and len(pulls(user)) == 1  # the PR was created
    from tests.a07.helpers import force_due

    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    assert len(pulls(user)) == 1 and status_of(gh, post)["pr_number"] == 1
    assert [b for b in fake_github.branches(user.pk, GH_OWNER, REPO) if b.startswith("aibw/")] == [
        pulls(user)[0]["head"]
    ]


def test_a07_r03_a_lost_branch_response_is_accepted_when_the_branch_holds_our_blobs(
    gh: Api, user: Any
) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.inject_fault(user.pk, "create_branch", "LOST_RESPONSE")
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    from tests.a07.helpers import force_due

    force_due(job["id"])
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS" and len(pulls(user)) == 1


def test_a07_r03_a_work_branch_with_other_content_is_never_overwritten(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    preview = new_preview(gh, post)
    branch = f"aibw/publish/{post['id'][:8]}-r{post['revision']}-{preview['preview_hash'][:8]}"
    fake_github.create_branch_from(user.pk, GH_OWNER, REPO, branch, from_branch=BRANCH)
    head = fake_github.branch_head(user.pk, GH_OWNER, REPO, branch)
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    job = job_of(gh, job["id"])
    assert job["state"] == "FAILED" and job["error"]["code"] == "A07_PR_BRANCH_CONFLICT"
    assert fake_github.branch_head(user.pk, GH_OWNER, REPO, branch) == head and pulls(user) == []


def test_a07_r03_merge_then_refresh_publishes_and_updates_the_post(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh, "병합 글")
    publish_now(gh, post)
    merge = fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    assert status_of(gh, post)["state"] == "PR_OPEN"  # the DB only knows what it was told
    st = refresh(gh, post)
    assert (
        st["state"] == "PUBLISHED"
        and st["pr_state"] == "MERGED"
        and st["remote_state"] == "IN_SYNC"
    )
    assert st["published_revision"] == post["revision"] and st["commit_sha"] == merge
    assert st["last_checked_at"] and st["removable_paths"] == [st["path"]]
    assert post_head(gh, post)["published_revision"] == post["revision"]
    assert [e.outcome for e in PublishEvent.objects.order_by("created_at")] == [
        "PR_OPENED",
        "PR_MERGED",
    ]
    assert refresh(gh, post)["state"] == "PUBLISHED"  # idempotent
    assert PublishEvent.objects.count() == 2


def test_a07_r03_merge_with_outside_edits_is_published_but_marked_modified(
    gh: Api, user: Any
) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    publish_now(gh, post)
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    path = status_of(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: b"edited after merge\n"})
    st = refresh(gh, post)
    assert st["state"] == "PUBLISHED" and st["remote_state"] == "MODIFIED"
    assert [e.outcome for e in PublishEvent.objects.order_by("created_at", "id")][-2:] == [
        "PR_MERGED",
        "EXTERNAL_MODIFIED",
    ] or {"PR_MERGED", "EXTERNAL_MODIFIED"} <= set(
        PublishEvent.objects.values_list("outcome", flat=True)
    )


def test_a07_r03_closing_the_pull_request_keeps_the_old_revision(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    publish_now(gh, post)
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    refresh(gh, post)
    first_revision = post["revision"]
    edit_text(gh, post, "두 번째 개정")
    publish_now(gh, post)
    assert status_of(gh, post)["state"] == "PR_OPEN"
    assert status_of(gh, post)["published_revision"] == first_revision  # kept while PR_OPEN
    fake_github.close_pull_request(user.pk, GH_OWNER, REPO, 2)
    st = refresh(gh, post)
    assert st["state"] == "PR_CLOSED" and st["pr_state"] == "CLOSED"
    assert st["published_revision"] == first_revision and st["outdated"] is True
    assert post_head(gh, post)["published_revision"] == first_revision
    summary = assert_matches(gh.get(f"{API}/publish/summary"), "PublishSummary.json")
    assert summary["counts"]["pr_closed"] == 1
    assert PublishEvent.objects.filter(outcome="PR_CLOSED", pr_number=2).count() == 1
    # Publishing again needs a new preview and opens a new pull request.
    publish_now(gh, post)
    assert status_of(gh, post)["state"] == "PR_OPEN" and status_of(gh, post)["pr_number"] == 3


def test_a07_r03_an_open_pull_request_is_a_warning_on_the_next_preview(gh: Api, user: Any) -> None:
    save_settings(gh, mode="PR")
    post = text_post(gh)
    publish_now(gh, post)
    preview = new_preview(gh, post)
    codes = {i["code"]: i["severity"] for i in preview["issues"]}
    assert codes["A07_OPEN_PR_EXISTS"] == "WARNING" and preview["blocked"] is False
    assert refresh(gh, post)["state"] == "PR_OPEN"  # still open: nothing changes


def test_a07_r03_refresh_refuses_while_a_job_is_active_or_when_nothing_was_published(
    gh: Api,
) -> None:
    save_settings(gh)
    post = text_post(gh)
    err = assert_error_body(
        gh.post(f"{API}/publish/status/refresh", {"post_id": post["id"]}), "A07_NOT_PUBLISHED", 409
    )
    assert err["retryable"] is False
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    active = assert_error_body(
        gh.post(f"{API}/publish/status/refresh", {"post_id": post["id"]}),
        "A07_OPERATION_ACTIVE",
        409,
    )
    assert active["details"]["job_id"] == job["id"]
    run_jobs()
    assert refresh(gh, post)["state"] == "PUBLISHED"


def test_a07_r03_refresh_validates_and_scopes_the_request(gh: Api, other_api: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    assert_error_body(
        gh.post(f"{API}/publish/status/refresh", {"post_id": str(uuid.uuid4())}), "NOT_FOUND", 404
    )
    assert_error_body(
        gh.post(f"{API}/publish/status/refresh", {"post_id": post["id"], "x": 1}),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(
        other_api.post(f"{API}/publish/status/refresh", {"post_id": post["id"]}), "NOT_FOUND", 404
    )
    assert_error_body(
        gh.post(
            f"{API}/publish/status/refresh",
            {"post_id": post["id"], "destination_id": str(uuid.uuid4())},
        ),
        "NOT_FOUND",
        404,
    )


def test_a07_r03_pr_mode_unpublish_opens_a_deletion_pr(gh: Api, user: Any) -> None:
    from tests.a07.helpers import submit as submit_job
    from tests.a07.helpers import unpublish_request

    save_settings(gh)
    post = text_post(gh, "철회 PR")
    publish_now(gh, post)
    st = status_of(gh, post)
    save_settings(gh, mode="PR")
    job = submit_job(gh, unpublish_request(post, st["destination_id"], st["removable_paths"]))
    run_jobs()
    assert job_of(gh, job["id"])["state"] == "SUCCESS"
    after = status_of(gh, post)
    assert after["state"] == "PR_OPEN" and after["operation"] == "UNPUBLISH"
    assert after["published_revision"] == post["revision"]  # still on the branch
    assert st["path"] in repo_files(user)
    (pr,) = pulls(user)
    assert pr["head"].startswith(f"aibw/unpublish/{post['id'][:8]}-")
    assert pr["title"] == 'docs(post): unpublish "철회 PR"'
    fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    done = refresh(gh, post)
    assert done["state"] == "UNPUBLISHED" and done["published_revision"] is None
    assert repo_files(user) == {} and post_head(gh, post)["published_revision"] is None
    assert Publication.objects.get(post_id=post["id"]).blob_sha == ""

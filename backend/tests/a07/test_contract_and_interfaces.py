"""The fake GitHub adapter keeps the Protocol's promises; the write scope, the management
command and the public interfaces of A07 (17.2, 17.5, 17.8, 19.7)."""

from __future__ import annotations

import io
import uuid
from typing import Any

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.publish import interfaces as publish
from apps.publish.adapters import fake_github
from apps.publish.adapters.base import (
    GitHubConflict,
    GitHubForbidden,
    GitHubInvalid,
    GitHubNotFound,
    GitHubProtected,
    GitHubRateLimited,
    GitHubTimeout,
    GitHubUnavailable,
    TreeChange,
    git_blob_sha,
)
from apps.publish.adapters.fake_github import FakeGitHubAdapter
from apps.publish.client import RepoClient, ScopeViolation
from apps.publish.models import PublishDestination
from tests.a03.helpers import Api
from tests.a05.helpers import run_jobs
from tests.a07.helpers import (
    API,
    BRANCH,
    GH_OWNER,
    REPO,
    connect_github,
    new_preview,
    publish_now,
    publish_request,
    save_settings,
    status_of,
    submit,
    text_post,
)


@pytest.fixture
def adapter(gh: Api, user: Any) -> FakeGitHubAdapter:
    return FakeGitHubAdapter(user.pk)


def test_a07_r02_fake_blob_ids_are_real_git_ids(adapter: FakeGitHubAdapter) -> None:
    sha = adapter.create_blob(GH_OWNER, REPO, b"hello\n")
    assert sha == "ce013625030ba8dba906f756967f9e9ca394464a" == git_blob_sha(b"hello\n")
    assert adapter.get_blob(GH_OWNER, REPO, sha) == b"hello\n"
    with pytest.raises(GitHubNotFound):
        adapter.get_blob(GH_OWNER, REPO, "0" * 40)


def test_a07_r02_fake_branch_updates_are_fast_forward_only(
    adapter: FakeGitHubAdapter, user: Any
) -> None:
    head = adapter.get_branch(GH_OWNER, REPO, BRANCH)
    blob = adapter.create_blob(GH_OWNER, REPO, b"x")
    tree = adapter.create_tree(
        GH_OWNER, REPO, base_tree_sha=head.tree_sha, changes=[TreeChange("a.md", blob)]
    )
    ours = adapter.create_commit(
        GH_OWNER, REPO, message="m", tree_sha=tree, parent_sha=head.commit_sha
    )
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {"b.md": b"y"})
    with pytest.raises(GitHubConflict):
        adapter.update_branch(GH_OWNER, REPO, BRANCH, ours)  # the branch moved: no force
    moved = adapter.get_branch(GH_OWNER, REPO, BRANCH)
    assert (
        moved.commit_sha != head.commit_sha
        and adapter.get_blob_sha(GH_OWNER, REPO, BRANCH, "a.md") is None
    )
    tree2 = adapter.create_tree(
        GH_OWNER, REPO, base_tree_sha=moved.tree_sha, changes=[TreeChange("a.md", blob)]
    )
    again = adapter.create_commit(
        GH_OWNER, REPO, message="m2", tree_sha=tree2, parent_sha=moved.commit_sha
    )
    adapter.update_branch(GH_OWNER, REPO, BRANCH, again)
    assert adapter.get_blob_sha(GH_OWNER, REPO, BRANCH, "a.md") == blob
    assert adapter.get_blob_sha(GH_OWNER, REPO, again, "b.md") == git_blob_sha(b"y")


def test_a07_r02_fake_tree_changes_delete_and_reject_unknown_blobs(
    adapter: FakeGitHubAdapter, user: Any
) -> None:
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {"a.md": b"1", "b.md": b"2"})
    head = adapter.get_branch(GH_OWNER, REPO, BRANCH)
    tree = adapter.create_tree(
        GH_OWNER, REPO, base_tree_sha=head.tree_sha, changes=[TreeChange("a.md", None)]
    )
    commit = adapter.create_commit(
        GH_OWNER, REPO, message="d", tree_sha=tree, parent_sha=head.commit_sha
    )
    adapter.update_branch(GH_OWNER, REPO, BRANCH, commit)
    assert adapter.get_blob_sha(GH_OWNER, REPO, BRANCH, "a.md") is None
    assert adapter.get_blob_sha(GH_OWNER, REPO, BRANCH, "b.md") is not None
    with pytest.raises(GitHubInvalid):
        adapter.create_tree(
            GH_OWNER, REPO, base_tree_sha=head.tree_sha, changes=[TreeChange("c.md", "9" * 40)]
        )


def test_a07_r03_fake_branches_pull_requests_and_protection(
    adapter: FakeGitHubAdapter, user: Any
) -> None:
    head = adapter.get_branch(GH_OWNER, REPO, BRANCH)
    blob = adapter.create_blob(GH_OWNER, REPO, b"x")
    tree = adapter.create_tree(
        GH_OWNER, REPO, base_tree_sha=head.tree_sha, changes=[TreeChange("a.md", blob)]
    )
    commit = adapter.create_commit(
        GH_OWNER, REPO, message="m", tree_sha=tree, parent_sha=head.commit_sha
    )
    assert adapter.get_branch_sha(GH_OWNER, REPO, "work") is None
    adapter.create_branch(GH_OWNER, REPO, "work", commit)
    with pytest.raises(GitHubConflict):
        adapter.create_branch(GH_OWNER, REPO, "work", commit)
    assert adapter.get_branch_sha(GH_OWNER, REPO, "work") == commit
    assert adapter.find_pull_request(GH_OWNER, REPO, head_branch="work", base_branch=BRANCH) is None
    pr = adapter.create_pull_request(
        GH_OWNER, REPO, title="t", body="b", head_branch="work", base_branch=BRANCH
    )
    assert (pr.number, pr.state, pr.merged) == (1, "OPEN", False)
    assert adapter.find_pull_request(GH_OWNER, REPO, head_branch="work", base_branch=BRANCH) == pr
    fake_github.protect_branch(user.pk, GH_OWNER, REPO, BRANCH)
    assert adapter.get_branch(GH_OWNER, REPO, BRANCH).protected is True
    with pytest.raises(GitHubProtected):
        adapter.update_branch(GH_OWNER, REPO, BRANCH, commit)
    merge = fake_github.merge_pull_request(user.pk, GH_OWNER, REPO, 1)
    merged = adapter.get_pull_request(GH_OWNER, REPO, 1)
    assert merged.merged and merged.state == "CLOSED" and merged.merge_commit_sha == merge
    assert adapter.get_blob_sha(GH_OWNER, REPO, BRANCH, "a.md") == blob
    with pytest.raises(GitHubNotFound):
        adapter.get_pull_request(GH_OWNER, REPO, 99)
    with pytest.raises(GitHubInvalid):
        adapter.create_pull_request(
            GH_OWNER, REPO, title="t", body="b", head_branch="nope", base_branch=BRANCH
        )


def test_a07_r01_fake_repository_listing_and_lookup(adapter: FakeGitHubAdapter, user: Any) -> None:
    assert adapter.viewer() == "tester"
    info = adapter.get_repository("TESTER", "Blog")
    assert (info.owner, info.name, info.can_push, info.private) == (GH_OWNER, REPO, True, False)
    with pytest.raises(GitHubNotFound):
        adapter.get_repository(GH_OWNER, "missing")
    with pytest.raises(GitHubNotFound):
        adapter.get_branch(GH_OWNER, REPO, "missing")
    fake_github.seed_repository(user.pk, "a", "z", private=True, default_branch="main")
    items, more = adapter.list_repositories(page=1, per_page=1)
    assert [(i.owner, i.name) for i in items] == [("a", "z")] and more is True


@pytest.mark.parametrize(
    ("error", "exc"),
    [
        ("TIMEOUT", GitHubTimeout),
        ("RATE_LIMIT", GitHubRateLimited),
        ("FORBIDDEN", GitHubForbidden),
        ("NOT_FOUND", GitHubNotFound),
        ("UNAVAILABLE", GitHubUnavailable),
        ("CONFLICT", GitHubConflict),
        ("PROTECTED", GitHubProtected),
    ],
)
def test_a07_r04_fake_fault_injection_fires_once_per_count(
    adapter: FakeGitHubAdapter, user: Any, error: str, exc: type
) -> None:
    fake_github.inject_fault(user.pk, "get_branch", error, times=2)
    for _ in range(2):
        with pytest.raises(exc):
            adapter.get_branch(GH_OWNER, REPO, BRANCH)
    assert adapter.get_branch(GH_OWNER, REPO, BRANCH).name == BRANCH
    assert fake_github.pending_faults(user.pk) == []


def test_a07_r04_lost_response_applies_the_write_then_fails(
    adapter: FakeGitHubAdapter, user: Any
) -> None:
    fake_github.inject_fault(user.pk, "create_blob", "LOST_RESPONSE")
    with pytest.raises(GitHubUnavailable):
        adapter.create_blob(GH_OWNER, REPO, b"landed")
    assert adapter.get_blob(GH_OWNER, REPO, git_blob_sha(b"landed")) == b"landed"
    with pytest.raises(ValueError):
        fake_github.inject_fault(user.pk, "get_branch", "BOGUS")
    with pytest.raises(ValueError):
        fake_github.inject_fault(user.pk, "no_such_op", "TIMEOUT")
    fake_github.inject_fault(user.pk, "*", "TIMEOUT")
    with pytest.raises(GitHubTimeout):
        adapter.viewer()
    fake_github.inject_fault(user.pk, "viewer", "TIMEOUT", times=3)
    fake_github.clear_faults(user.pk)
    assert adapter.viewer() == "tester"


def test_a07_r04_the_fake_asks_a10_for_the_token_on_every_call(user: Any) -> None:
    from shared.errors import AppError

    seed_fake = FakeGitHubAdapter(user.pk)
    with pytest.raises(AppError) as caught:  # GitHub was never connected for this user
        seed_fake.viewer()
    assert caught.value.code == "A10_CONNECTION_NOT_CONNECTED"


def test_a07_r01_writes_cannot_leave_the_destination_repository(gh: Api, user: Any) -> None:
    save_settings(gh)
    fake_github.seed_repository(user.pk, GH_OWNER, "other", private=False, default_branch="main")
    dest = PublishDestination.objects.get()
    client = RepoClient(FakeGitHubAdapter(user.pk), dest)
    assert client.head().name == BRANCH and client.create_blob(b"ok")
    for owner, repo in ((GH_OWNER, "other"), ("someone", REPO)):
        with pytest.raises(ScopeViolation):
            client.call("create_blob", owner, repo, b"nope")
        with pytest.raises(ScopeViolation):
            client.call("update_branch", owner, repo, "main", "a" * 40)
    assert client.call("get_branch", "TESTER", "BLOG", BRANCH).name == BRANCH  # case-insensitive
    assert fake_github.branch_files(user.pk, GH_OWNER, "other", "main") == {}


def test_a07_r01_no_adapter_call_in_a07_can_force_an_update() -> None:
    import inspect

    from apps.publish.adapters import base

    assert "force" not in inspect.signature(base.GitHubAdapter.update_branch).parameters
    from apps.publish import client as client_module

    assert "force=True" not in inspect.getsource(client_module)


def test_a07_r04_fake_github_fault_command(gh: Api, user: Any) -> None:
    out = io.StringIO()
    call_command(
        "fake_github_fault",
        user=user.email,
        op="get_branch",
        error="RATE_LIMIT",
        times=2,
        retry_after=7,
        stdout=out,
    )
    assert "injected RATE_LIMIT x2" in out.getvalue()
    adapter = FakeGitHubAdapter(user.pk)
    with pytest.raises(GitHubRateLimited) as caught:
        adapter.get_branch(GH_OWNER, REPO, BRANCH)
    assert caught.value.retry_after_seconds == 7
    call_command("fake_github_fault", user=str(user.pk), clear=True, stdout=out)
    assert adapter.get_branch(GH_OWNER, REPO, BRANCH).name == BRANCH
    with pytest.raises(CommandError):
        call_command("fake_github_fault", user=user.email)
    with pytest.raises(CommandError):
        call_command("fake_github_fault", user="nobody@example.com", error="TIMEOUT")
    with pytest.raises(CommandError):
        call_command("fake_github_fault", user=user.email, error="TIMEOUT", op="bogus")


def test_a07_r04_fake_github_fault_command_is_test_only(user: Any, settings: Any) -> None:
    settings.APP_ENV = "STAGING"
    with pytest.raises(CommandError, match="APP_ENV=TEST"):
        call_command("fake_github_fault", user=user.email, error="TIMEOUT")
    settings.APP_ENV = "TEST"
    settings.AIBW_EXTERNAL_MODE = "real"
    with pytest.raises(CommandError, match="fake externals"):
        call_command("fake_github_fault", user=user.email, error="TIMEOUT")


def test_a07_fake_github_seed_command_creates_a_repository_and_branch(
    gh: Api, user: Any, other_user: Any, other_api: Api
) -> None:
    out = io.StringIO()
    call_command(
        "fake_github_seed",
        user=user.email,
        owner="seeded",
        repo="blog",
        branch="trunk",
        private=True,
        stdout=out,
    )
    assert "seeded seeded/blog@trunk" in out.getvalue()
    adapter = FakeGitHubAdapter(user.pk)
    info = adapter.get_repository("seeded", "blog")
    assert info.private is True and info.default_branch == "trunk" and info.can_push is True
    assert adapter.get_branch("seeded", "blog", "trunk").name == "trunk"
    names = [r.name for r in adapter.list_repositories(page=1, per_page=50)[0]]
    assert "blog" in names
    connect_github(other_api)
    with pytest.raises(GitHubNotFound):  # per user: another account sees nothing
        FakeGitHubAdapter(other_user.pk).get_repository("seeded", "blog")
    call_command("fake_github_seed", user=str(user.pk), owner="ro", repo="docs", read_only=True)
    assert FakeGitHubAdapter(user.pk).get_repository("ro", "docs").can_push is False
    with pytest.raises(CommandError):
        call_command("fake_github_seed", user="nobody@example.com", owner="a", repo="b")


def test_a07_fake_github_seed_command_is_test_only(user: Any, settings: Any) -> None:
    settings.APP_ENV = "STAGING"
    with pytest.raises(CommandError, match="APP_ENV=TEST"):
        call_command("fake_github_seed", user=user.email, owner="a", repo="b")
    settings.APP_ENV = "TEST"
    settings.AIBW_EXTERNAL_MODE = "real"
    with pytest.raises(CommandError, match="fake externals"):
        call_command("fake_github_seed", user=user.email, owner="a", repo="b")


def test_a07_r04_a_fault_from_the_command_reaches_a_running_job(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    call_command(
        "fake_github_fault",
        user=user.email,
        op="create_blob",
        error="TIMEOUT",
        stdout=io.StringIO(),
    )
    job = submit(gh, publish_request(post, preview))
    run_jobs()
    assert gh.get(f"{API}/jobs/{job['id']}").json()["error"]["code"] == "A07_GITHUB_API_TIMEOUT"


def test_a07_interfaces_status_summary_and_active_job(gh: Api, user: Any, other_user: Any) -> None:
    save_settings(gh)
    post = text_post(gh, "인터페이스")
    post_id = uuid.UUID(post["id"])
    nothing = publish.publish_status(user.pk, post_id)
    assert nothing.state == "NOT_PUBLISHED" and nothing.post_exists is True
    assert nothing.to_dict()["destination_id"] is not None and nothing.published_revision is None
    assert publish.post_publications(user.pk, post_id) == []
    assert publish.has_active_publish_job(user.pk, post_id) is False
    job = submit(gh, publish_request(post, new_preview(gh, post)))
    assert publish.has_active_publish_job(user.pk, post_id) is True
    assert publish.has_active_publish_job(other_user.pk, post_id) is False
    run_jobs()
    assert publish.has_active_publish_job(user.pk, post_id) is False
    (view,) = publish.post_publications(user.pk, post_id)
    assert view.state == "PUBLISHED" and view.job_id == uuid.UUID(job["id"])
    assert view.to_dict() == status_of(gh, post)
    summary = publish.publish_summary(user.pk)
    assert summary.counts["published_current"] == 1 and summary.destination is not None
    assert summary.to_dict()["recent"][0]["outcome"] == "PUBLISHED"
    empty = publish.publish_summary(other_user.pk)
    assert empty.connection_status == "NOT_CONNECTED" and empty.destination is None
    assert sum(empty.counts.values()) == 0
    from shared.errors import AppError

    with pytest.raises(AppError):
        publish.publish_status(other_user.pk, post_id)  # NOT_FOUND for a foreign post


def test_a07_interface_status_survives_permanent_deletion(gh: Api, user: Any) -> None:
    from apps.posts.models import Post

    save_settings(gh)
    post = text_post(gh)
    publish_now(gh, post)
    Post.objects.filter(pk=post["id"]).delete()
    view = publish.publish_status(user.pk, uuid.UUID(post["id"]))
    assert view.post_exists is False and view.state == "PUBLISHED"
    (listed,) = publish.post_publications(user.pk, uuid.UUID(post["id"]))
    assert listed.path and listed.removable_paths

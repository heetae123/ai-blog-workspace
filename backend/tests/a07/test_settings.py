"""A07-R01: publish settings, repository list and destination rules (MODULE_CONTRACTS 17.2)."""

from __future__ import annotations

from typing import Any

import pytest

from apps.publish.adapters import fake_github
from apps.publish.models import PublishDestination
from tests.a03.helpers import Api
from tests.a07.helpers import (
    API,
    ASSETS_DIR,
    BRANCH,
    GH_OWNER,
    POSTS_DIR,
    REPO,
    connect_github,
    new_preview,
    publish_now,
    save_settings,
    seed_default_repo,
    settings_body,
    status_of,
    text_post,
)
from tests.helpers import assert_error_body, assert_matches


def test_a07_r01_settings_start_empty_and_reflect_connection(api: Api, user: Any) -> None:
    body = assert_matches(api.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert body == {"connection_status": "NOT_CONNECTED", "active": None, "past": []}
    connect_github(api)
    body = assert_matches(api.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert body["connection_status"] == "CONNECTED" and body["active"] is None


def test_a07_r01_repository_list_pages_and_flags(gh: Api, user: Any) -> None:
    fake_github.seed_repository(user.pk, GH_OWNER, "alpha", private=True, default_branch="trunk")
    fake_github.seed_repository(
        user.pk, "team", "docs", private=False, default_branch="main", can_push=False
    )
    first = assert_matches(gh.get(f"{API}/publish/repositories", limit=2), "RepositoryPage.json")
    assert [(r["owner"], r["name"]) for r in first["items"]] == [
        ("team", "docs"),
        ("tester", "alpha"),
    ]
    assert first["items"][0]["can_push"] is False and first["items"][1]["private"] is True
    assert first["items"][1]["default_branch"] == "trunk"
    assert first["next_cursor"] == "2"
    second = assert_matches(
        gh.get(f"{API}/publish/repositories", limit=2, cursor=first["next_cursor"]),
        "RepositoryPage.json",
    )
    assert [(r["owner"], r["name"]) for r in second["items"]] == [("tester", "blog")]
    assert second["next_cursor"] is None


@pytest.mark.parametrize(
    "query",
    [{"limit": 0}, {"limit": 101}, {"limit": "x"}, {"cursor": "abc"}, {"cursor": "0"}],
)
def test_a07_r01_repository_list_rejects_bad_paging(gh: Api, query: dict[str, Any]) -> None:
    assert_error_body(gh.get(f"{API}/publish/repositories", **query), "VALIDATION_FAILED", 422)


def test_a07_r01_save_direct_input_records_visibility(gh: Api) -> None:
    body = save_settings(gh)
    active = body["active"]
    assert (active["owner"], active["repo"], active["branch"]) == (GH_OWNER, REPO, BRANCH)
    assert active["posts_dir"] == POSTS_DIR and active["assets_dir"] == ASSETS_DIR
    assert active["mode"] == "DIRECT" and active["active"] is True and active["private"] is False
    assert active["verified_at"] and active["html_url"] == f"https://github.com/{GH_OWNER}/{REPO}"
    assert body["past"] == []
    again = assert_matches(gh.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert again == body


def test_a07_r01_missing_repository_branch_and_push_permission(gh: Api, user: Any) -> None:
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body(repo="nope")), "A07_REPO_NOT_FOUND", 422
    )
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body(branch="gone")), "A07_BRANCH_NOT_FOUND", 422
    )
    fake_github.set_can_push(user.pk, GH_OWNER, REPO, False)
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "A07_REPO_NOT_WRITABLE", 422
    )
    body = assert_matches(gh.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert body["active"] is None  # nothing was saved by the failures


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"assets_dir": ""}, "assets_dir"),
        ({"assets_dir": POSTS_DIR}, "assets_dir"),
        ({"assets_dir": "media"}, "assets_dir"),
        ({"posts_dir": "docs", "assets_dir": "posts/assets"}, "assets_dir"),
        ({"posts_dir": "posts", "assets_dir": "posts-assets"}, "assets_dir"),
        ({"posts_dir": "../x"}, "posts_dir"),
        ({"posts_dir": "/abs"}, "posts_dir"),
        ({"posts_dir": ".github"}, "posts_dir"),
        ({"posts_dir": "a//b"}, "posts_dir"),
        ({"posts_dir": "posts/"}, "posts_dir"),
        ({"posts_dir": "a b"}, "posts_dir"),
        ({"branch": "a..b"}, "branch"),
        ({"branch": "-x"}, "branch"),
        ({"branch": "x.lock"}, "branch"),
        ({"repo": ".."}, "repo"),
        ({"repo": "a b"}, "repo"),
        ({"owner": "-bad"}, "owner"),
        ({"mode": "FORCE"}, "mode"),
        ({"profile": "DEFAULT"}, "profile"),
        ({"extra": 1}, "extra"),
    ],
)
def test_a07_r01_path_and_name_constraints(gh: Api, overrides: dict[str, Any], field: str) -> None:
    resp = gh.put(f"{API}/publish/settings", settings_body(**overrides))
    body = assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert field in body["details"]["fields"]


def test_a07_r01_root_posts_dir_needs_a_separate_assets_dir(gh: Api) -> None:
    body = save_settings(gh, posts_dir="", assets_dir="assets")
    assert body["active"]["posts_dir"] == "" and body["active"]["assets_dir"] == "assets"


def test_a07_r01_same_target_reuses_id_and_only_mode_changes(gh: Api) -> None:
    first = save_settings(gh)["active"]
    changed = save_settings(gh, mode="PR")["active"]
    assert changed["id"] == first["id"] and changed["mode"] == "PR"
    # Owner and repository names compare case-insensitively.
    again = save_settings(gh, owner="TESTER", repo="Blog", mode="DIRECT")["active"]
    assert again["id"] == first["id"] and again["owner"] == GH_OWNER and again["repo"] == REPO
    assert PublishDestination.objects.count() == 1


def test_a07_r01_new_target_keeps_the_old_one_and_published_files(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh, "옛 대상 글")
    assert publish_now(gh, post)["state"] == "SUCCESS"
    old = status_of(gh, post)
    old_path = old["path"]
    fake_github.seed_repository(user.pk, GH_OWNER, "second", private=True, default_branch="main")
    moved = save_settings(gh, repo="second")
    assert moved["active"]["repo"] == "second" and moved["active"]["private"] is True
    assert [d["id"] for d in moved["past"]] == [old["destination_id"]]  # it has records
    assert moved["past"][0]["active"] is False
    # Nothing was moved or deleted in the old repository, and the post still points at it.
    assert old_path in fake_github.branch_files(user.pk, GH_OWNER, REPO, BRANCH)
    after = status_of(gh, post)
    assert after["destination_id"] == old["destination_id"] and after["state"] == "PUBLISHED"
    # Going back reuses the old id.
    back = save_settings(gh)
    assert back["active"]["id"] == old["destination_id"]
    assert [d["repo"] for d in back["past"]] == []  # the second one has no records


def test_a07_r01_destinations_without_records_are_not_listed_as_past(gh: Api, user: Any) -> None:
    save_settings(gh)
    fake_github.seed_repository(user.pk, GH_OWNER, "second", private=False, default_branch="main")
    body = save_settings(gh, repo="second")
    assert body["past"] == []
    assert PublishDestination.objects.filter(active=True).count() == 1


def test_a07_r01_requires_a_usable_github_connection(api: Api, user: Any) -> None:
    seed_default_repo(user.pk)
    assert_error_body(
        api.put(f"{API}/publish/settings", settings_body()), "A10_CONNECTION_NOT_CONNECTED", 409
    )
    assert_error_body(api.get(f"{API}/publish/repositories"), "A10_CONNECTION_NOT_CONNECTED", 409)


def test_a07_r01_rejected_token_makes_the_connection_reauth_required(gh: Api, user: Any) -> None:
    fake_github.inject_fault(user.pk, "get_repository", "AUTH")
    body = assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "A10_CONNECTION_REAUTH_REQUIRED", 409
    )
    assert body["retryable"] is False
    current = assert_matches(gh.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert current["connection_status"] == "REAUTH_REQUIRED"
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "A10_CONNECTION_REAUTH_REQUIRED", 409
    )


def test_a07_r01_a_rate_limit_is_transient_and_a_later_success_resets_the_connection(
    gh: Api, user: Any
) -> None:
    """E2E-D3: one 429 sets ERROR; any later successful GitHub call puts it back to CONNECTED."""
    fake_github.inject_fault(user.pk, "list_repositories", "RATE_LIMIT")
    assert_error_body(gh.get(f"{API}/publish/repositories"), "RATE_LIMITED", 429)
    assert gh.get(f"{API}/publish/settings").json()["connection_status"] == "ERROR"
    assert gh.get(f"{API}/publish/repositories").status_code == 200
    assert gh.get(f"{API}/publish/settings").json()["connection_status"] == "CONNECTED"
    # Saving settings is a successful call too.
    fake_github.inject_fault(user.pk, "list_repositories", "RATE_LIMIT")
    assert_error_body(gh.get(f"{API}/publish/repositories"), "RATE_LIMITED", 429)
    assert gh.get(f"{API}/publish/settings").json()["connection_status"] == "ERROR"
    save_settings(gh)
    assert gh.get(f"{API}/publish/settings").json()["connection_status"] == "CONNECTED"
    # So is a preview.
    post = text_post(gh)
    fake_github.inject_fault(user.pk, "list_repositories", "RATE_LIMIT")
    assert_error_body(gh.get(f"{API}/publish/repositories"), "RATE_LIMITED", 429)
    new_preview(gh, post)
    assert gh.get(f"{API}/publish/settings").json()["connection_status"] == "CONNECTED"


def test_a07_r01_rate_limit_and_outage_are_reported(gh: Api, user: Any) -> None:
    fake_github.set_option(user.pk, "retry_after", 90)
    fake_github.inject_fault(user.pk, "list_repositories", "RATE_LIMIT")
    resp = gh.get(f"{API}/publish/repositories")
    body = assert_error_body(resp, "RATE_LIMITED", 429)
    assert resp["Retry-After"] == "90" and body["details"]["retry_after_seconds"] == 90
    fake_github.inject_fault(user.pk, "get_repository", "UNAVAILABLE")
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "EXTERNAL_SERVICE_ERROR", 502
    )
    fake_github.inject_fault(user.pk, "get_repository", "TIMEOUT")
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "A07_GITHUB_API_TIMEOUT", 504
    )
    fake_github.inject_fault(user.pk, "get_repository", "FORBIDDEN")
    assert_error_body(
        gh.put(f"{API}/publish/settings", settings_body()), "A07_GITHUB_PERMISSION_DENIED", 502
    )


def test_a07_r01_settings_belong_to_one_user(gh: Api, other_api: Api, other_user: Any) -> None:
    save_settings(gh)
    seed_default_repo(other_user.pk)
    connect_github(other_api)
    body = assert_matches(other_api.get(f"{API}/publish/settings"), "PublishSettings.json")
    assert body["active"] is None and body["past"] == []
    theirs = save_settings(other_api)["active"]
    mine = assert_matches(gh.get(f"{API}/publish/settings"), "PublishSettings.json")["active"]
    assert theirs["id"] != mine["id"]

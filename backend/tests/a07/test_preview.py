"""A07-R01/R04: the server-built, server-stored preview and its approval hash (17.3, 17.4)."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timedelta
from typing import Any

from django.utils import timezone

from apps.posts.models import Post
from apps.publish import interfaces as publish
from apps.publish.adapters import fake_github
from apps.publish.adapters.base import git_blob_sha
from apps.publish.models import PublishPreview
from shared.errors import AppError
from tests.a03.helpers import Api, create_post
from tests.a07.helpers import (
    API,
    BRANCH,
    GH_OWNER,
    REPO,
    edit_text,
    new_preview,
    post_with_image,
    publish_now,
    publish_request,
    save_settings,
    submit,
    text_post,
)
from tests.helpers import assert_error_body, assert_matches


def issue_codes(preview: dict[str, Any]) -> dict[str, str]:
    return {i["code"]: i["severity"] for i in preview["issues"]}


def test_a07_r02_preview_is_the_exact_file_with_front_matter(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh, "한글 제목", "첫 문단", "둘째 문단")
    preview = new_preview(gh, post)
    slug = next(p for p in [preview["path"]])[len("posts/") : -len(".md")]
    assert preview["path"] == f"posts/{slug}.md" and preview["action"] == "CREATE"
    assert preview["file_url"] == f"https://github.com/{GH_OWNER}/{REPO}/blob/{BRANCH}/posts/" + (
        __import__("urllib.parse").parse.quote(f"{slug}.md")
    )
    lines = preview["markdown"].split("\n")
    assert lines[:5] == [
        "---",
        'title: "한글 제목"',
        f'slug: "{slug}"',
        f'post_id: "{post["id"]}"',
        f"revision: {post['revision']}",
    ]
    assert lines[5] == "tags: []" and lines[6].startswith('created_at: "20')
    assert lines[7].startswith('updated_at: "20') and lines[8] == "---" and lines[9] == ""
    assert lines[10:] == ["첫 문단", "", "둘째 문단", ""]  # LF, one trailing newline
    assert not preview["markdown"].endswith("\n\n")
    (file,) = preview["files"]
    raw = preview["markdown"].encode("utf-8")
    assert file == {
        "path": preview["path"],
        "kind": "POST",
        "asset_id": None,
        "size": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "blob_sha": git_blob_sha(raw),
        "change": "ADD",
    }
    assert preview["asset_ids"] == [] and preview["blocked"] is False
    assert preview["mode"] == "DIRECT" and preview["destination"]["active"] is True
    assert preview["expires_at"] > preview["created_at"]


def test_a07_r02_empty_title_and_category_tags_in_front_matter(gh: Api) -> None:
    save_settings(gh)
    cat = assert_matches(
        gh.post(f"{API}/categories", {"name": "대분류"}),
        "Category.json",
        201,
    )
    sub = assert_matches(
        gh.post(f"{API}/categories", {"name": "소분류", "parent_id": cat["id"]}),
        "Category.json",
        201,
    )
    tags = [
        assert_matches(gh.post(f"{API}/tags", {"name": n}), "Tag.json", 201)
        for n in ("zeta", "alpha")
    ]
    post = create_post(gh, "")
    resp = gh.patch(
        f"{API}/posts/{post['id']}",
        {
            "category_id": sub["id"],
            "tag_ids": [t["id"] for t in tags],
            "base_revision": post["revision"],
        },
    )
    post["revision"] = assert_matches(resp, "Post.json")["revision"]
    preview = new_preview(gh, post)
    head = preview["markdown"].split("---")[1]
    assert 'title: "제목 없음"' in head
    assert 'category: "대분류/소분류"' in head
    assert 'tags: ["alpha", "zeta"]' in head  # normalised-name order


def test_a07_r02_images_use_paths_relative_to_the_post_file(gh: Api) -> None:
    save_settings(gh)
    post = post_with_image(gh)
    preview = new_preview(gh, post)
    asset = next(f for f in preview["files"] if f["kind"] == "ASSET")
    assert asset["asset_id"] == post["asset_id"] and asset["change"] == "ADD"
    assert asset["path"].startswith("posts/assets/") and asset["path"].endswith(".png")
    assert preview["asset_ids"] == [post["asset_id"]]
    relative = asset["path"][len("posts/") :]
    assert f"]({relative})" in preview["markdown"]
    assert [f["path"] for f in preview["files"]] == sorted(f["path"] for f in preview["files"])
    assert issue_codes(preview)["A07_IMAGE_METADATA"] == "INFO"


def test_a07_r04_preview_hash_is_canonical_and_content_addressed(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh, "해시")
    first, second = new_preview(gh, post), new_preview(gh, post)
    assert first["id"] != second["id"] and first["preview_hash"] == second["preview_hash"]
    body = {
        "v": 1,
        "post_id": post["id"],
        "revision": first["revision"],
        "content_hash": first["content_hash"],
        "destination_id": first["destination"]["id"],
        "mode": "DIRECT",
        "converter_version": first["converter_version"],
        "files": [
            {"path": f["path"], "sha256": f["sha256"], "size": f["size"]} for f in first["files"]
        ],
    }
    expected = hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()
    assert first["preview_hash"] == expected
    edit_text(gh, post, "바뀐 본문")
    assert new_preview(gh, post)["preview_hash"] != first["preview_hash"]
    save_settings(gh, mode="PR")
    assert new_preview(gh, post)["mode"] == "PR"


def test_a07_r04_warnings_and_repository_visibility_issues(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    codes = issue_codes(new_preview(gh, post))
    assert codes["A07_REPO_PUBLIC"] == "WARNING"
    assert codes["A07_VERSION_NOT_PRESERVED"] == "INFO"  # Drive is not connected
    fake_github.seed_repository(user.pk, GH_OWNER, "secret", private=True, default_branch="main")
    save_settings(gh, repo="secret")
    codes = issue_codes(new_preview(gh, post))
    assert codes["A07_REPO_PRIVATE"] == "INFO" and "A07_REPO_PUBLIC" not in codes


def test_a07_r04_blocking_when_the_path_is_taken_by_another_file(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    path = new_preview(gh, post)["path"]
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {path: b"someone else's file"})
    preview = new_preview(gh, post)
    assert preview["blocked"] is True and issue_codes(preview)["A07_PATH_OCCUPIED"] == "BLOCKING"
    body = publish_request(post, preview)
    assert_error_body(gh.post(f"{API}/jobs", body), "A07_PREVIEW_BLOCKED", 422)
    assert fake_github.read_file(user.pk, GH_OWNER, REPO, BRANCH, path) == b"someone else's file"


def test_a07_r04_an_older_unblocked_preview_with_the_same_hash_cannot_bypass_the_block(
    gh: Api, user: Any
) -> None:
    """The hash leaves out the branch state, so the first (clean) preview and the second (blocked)
    one share it. Intake must judge by the newest preview every time, not by an arbitrary row."""
    save_settings(gh)
    post = text_post(gh)
    first = new_preview(gh, post)
    fake_github.external_commit(user.pk, GH_OWNER, REPO, BRANCH, {first["path"]: b"theirs"})
    second = new_preview(gh, post)
    assert first["preview_hash"] == second["preview_hash"] and second["blocked"] is True
    for _ in range(5):
        assert_error_body(
            gh.post(f"{API}/jobs", publish_request(post, first)), "A07_PREVIEW_BLOCKED", 422
        )


def test_a07_r04_an_identical_file_on_the_branch_is_unchanged_not_blocked(
    gh: Api, user: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    fake_github.external_commit(
        user.pk, GH_OWNER, REPO, BRANCH, {preview["path"]: preview["markdown"].encode()}
    )
    again = new_preview(gh, post)
    assert again["action"] == "UNCHANGED" and again["blocked"] is False
    assert [f["change"] for f in again["files"]] == ["UNCHANGED"]
    assert "A07_PATH_OCCUPIED" not in issue_codes(again)


def test_a07_r04_asset_limits_are_blocking(gh: Api, settings: Any, monkeypatch: Any) -> None:
    save_settings(gh)
    post = post_with_image(gh)
    settings.AIBW_PUBLISH_ASSET_MAX_BYTES = 10
    big = new_preview(gh, post)
    assert big["blocked"] is True and issue_codes(big)["A07_ASSET_TOO_LARGE"] == "BLOCKING"
    assert big["markdown"] == "" and big["files"] == []
    settings.AIBW_PUBLISH_ASSET_MAX_BYTES = 25 * 1024 * 1024
    settings.AIBW_PUBLISH_TOTAL_MAX_BYTES = 10
    total = new_preview(gh, post)
    assert issue_codes(total)["A07_ASSET_TOO_LARGE"] == "BLOCKING" and total["blocked"] is True
    settings.AIBW_PUBLISH_TOTAL_MAX_BYTES = 50 * 1024 * 1024
    monkeypatch.setattr("apps.publish.conf.MAX_ASSETS", 0)
    many = new_preview(gh, post)
    assert issue_codes(many)["A07_TOO_MANY_ASSETS"] == "BLOCKING" and many["blocked"] is True
    monkeypatch.setattr("apps.publish.conf.MAX_ASSETS", 40)
    assert new_preview(gh, post)["blocked"] is False


def test_a07_r04_unreadable_asset_is_blocking(gh: Api, monkeypatch: Any) -> None:
    save_settings(gh)
    post = post_with_image(gh)

    def unavailable(*args: Any, **kwargs: Any) -> bytes:
        raise AppError("A06_ASSET_UNAVAILABLE", 503, "읽을 수 없음", True)

    monkeypatch.setattr("apps.publish.previews.assets.read_asset_bytes", unavailable)
    preview = new_preview(gh, post)
    assert (
        preview["blocked"] is True and issue_codes(preview)["A07_ASSET_UNAVAILABLE"] == "BLOCKING"
    )


def test_a07_r04_converter_blocking_warning_blocks_and_empties_the_markdown(
    gh: Api, monkeypatch: Any
) -> None:
    save_settings(gh)
    post = text_post(gh)

    def blocked(document: Any, asset_paths: Any) -> dict[str, Any]:
        return {
            "converter_version": "1.0.0+schema.1",
            "warnings": [
                {
                    "code": "A04_ASSET_PATH_MISSING",
                    "path": "/doc",
                    "message": "경로 없음",
                    "severity": "BLOCKING",
                }
            ],
            "blocked": True,
        }

    monkeypatch.setattr("apps.publish.previews.converter.document_to_github_markdown", blocked)
    preview = new_preview(gh, post)
    assert preview["blocked"] is True and preview["markdown"] == "" and preview["files"] == []
    assert preview["warnings"][0]["severity"] == "BLOCKING"
    assert_error_body(
        gh.post(f"{API}/jobs", publish_request(post, preview)), "A07_PREVIEW_BLOCKED", 422
    )


def test_a07_r04_other_destination_is_announced(gh: Api, user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    assert publish_now(gh, post)["state"] == "SUCCESS"
    fake_github.seed_repository(user.pk, GH_OWNER, "second", private=False, default_branch="main")
    save_settings(gh, repo="second")
    preview = new_preview(gh, post)
    assert issue_codes(preview)["A07_OTHER_DESTINATION"] == "INFO" and preview["action"] == "CREATE"


def test_a07_r04_preview_preconditions(gh: Api, api: Api) -> None:
    post = text_post(gh)
    body = {"post_id": post["id"], "revision": post["revision"]}
    err = assert_error_body(gh.post(f"{API}/publish/previews", body), "A07_NOT_CONFIGURED", 409)
    assert err["details"]["reason"] == "NO_ACTIVE_DESTINATION"
    save_settings(gh)
    stale = gh.post(f"{API}/publish/previews", {**body, "revision": post["revision"] + 1})
    detail = assert_error_body(stale, "REVISION_CONFLICT", 409)["details"]
    assert detail["current_revision"] == post["revision"]
    assert_error_body(
        gh.post(f"{API}/publish/previews", {**body, "revision": 0}), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        gh.post(f"{API}/publish/previews", {"post_id": "nope", "revision": 1}),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(
        gh.post(f"{API}/publish/previews", {**body, "x": 1}), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        gh.post(f"{API}/publish/previews", {"post_id": str(uuid.uuid4()), "revision": 1}),
        "NOT_FOUND",
        404,
    )
    assert gh.delete(f"{API}/posts/{post['id']}").status_code == 204
    assert_error_body(gh.post(f"{API}/publish/previews", body), "A03_POST_TRASHED", 409)


def test_a07_r04_preview_can_be_read_again_until_it_expires(gh: Api, other_api: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    again = assert_matches(gh.get(f"{API}/publish/previews/{preview['id']}"), "PublishPreview.json")
    assert again == preview
    assert_error_body(other_api.get(f"{API}/publish/previews/{preview['id']}"), "NOT_FOUND", 404)
    PublishPreview.objects.filter(pk=preview["id"]).update(
        expires_at=timezone.now() - timedelta(seconds=1)
    )
    assert_error_body(gh.get(f"{API}/publish/previews/{preview['id']}"), "NOT_FOUND", 404)
    assert_error_body(gh.get(f"{API}/publish/previews/{uuid.uuid4()}"), "NOT_FOUND", 404)


def test_a07_r04_expired_unused_previews_are_cleaned_on_the_next_request(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    old = new_preview(gh, post)
    PublishPreview.objects.filter(pk=old["id"]).update(
        expires_at=timezone.now() - timedelta(hours=1)
    )
    new_preview(gh, post)
    assert not PublishPreview.objects.filter(pk=old["id"]).exists()
    assert PublishPreview.objects.count() == 1


def test_a07_r04_preview_ttl_follows_the_setting(gh: Api, settings: Any) -> None:
    save_settings(gh)
    settings.AIBW_PUBLISH_PREVIEW_TTL_SECONDS = 60
    post = text_post(gh)
    preview = new_preview(gh, post)
    created = datetime.fromisoformat(preview["created_at"])
    expires = datetime.fromisoformat(preview["expires_at"])
    assert expires - created == timedelta(seconds=60)


def test_a07_r04_purge_post_previews_interface(gh: Api, user: Any, other_user: Any) -> None:
    save_settings(gh)
    post = text_post(gh)
    new_preview(gh, post)
    new_preview(gh, post)
    other = text_post(gh, "다른 글")
    new_preview(gh, other)
    assert publish.purge_post_previews(other_user.pk, uuid.UUID(post["id"])) == 0
    assert publish.purge_post_previews(user.pk, uuid.UUID(post["id"])) == 2
    assert PublishPreview.objects.count() == 1
    assert Post.objects.filter(pk=post["id"]).exists()


def test_a07_r04_a_finished_job_releases_its_preview_bytes(gh: Api) -> None:
    save_settings(gh)
    post = text_post(gh)
    preview = new_preview(gh, post)
    job = submit(gh, publish_request(post, preview))
    row = PublishPreview.objects.get(pk=preview["id"])
    assert str(row.job_id) == job["id"]  # bound at intake
    from tests.a05.helpers import run_jobs

    run_jobs()
    assert not PublishPreview.objects.filter(pk=preview["id"]).exists()
    assert_error_body(gh.get(f"{API}/publish/previews/{preview['id']}"), "NOT_FOUND", 404)

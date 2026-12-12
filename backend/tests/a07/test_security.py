"""CSRF, authentication and ownership on every A07 endpoint."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from tests.a03.helpers import Api
from tests.a07.helpers import (
    API,
    new_preview,
    publish_now,
    publish_request,
    save_settings,
    settings_body,
    status_of,
    text_post,
    unpublish_request,
)
from tests.helpers import assert_error_body

GET_ENDPOINTS = [
    "/publish/settings",
    "/publish/repositories",
    "/publish/summary",
    "/publish/history",
    f"/publish/status?post_id={uuid.uuid4()}",
    f"/publish/remote?post_id={uuid.uuid4()}",
    f"/publish/previews/{uuid.uuid4()}",
]


@pytest.mark.parametrize("path", GET_ENDPOINTS)
def test_a07_requires_login(path: str) -> None:
    assert_error_body(Api().get(f"{API}{path}"), "AUTH_REQUIRED", 401)


def test_a07_mutations_require_login_and_csrf(gh: Api) -> None:
    anonymous = Api()
    for method, path, body in (
        ("put", "/publish/settings", settings_body()),
        ("post", "/publish/previews", {"post_id": str(uuid.uuid4()), "revision": 1}),
        ("post", "/publish/status/refresh", {"post_id": str(uuid.uuid4())}),
    ):
        assert_error_body(getattr(anonymous, method)(f"{API}{path}", body), "AUTH_REQUIRED", 401)
        assert_error_body(getattr(gh, method)(f"{API}{path}", body, csrf=False), "CSRF_FAILED", 403)
        assert_error_body(
            getattr(gh, method)(f"{API}{path}", body, csrf="forged"), "CSRF_FAILED", 403
        )
    post = text_post(gh)
    save_settings(gh)
    assert_error_body(
        gh.post(f"{API}/jobs", publish_request(post, new_preview(gh, post)), csrf=False),
        "CSRF_FAILED",
        403,
    )
    assert_error_body(
        anonymous.post(f"{API}/jobs", {"kind": "GITHUB_UNPUBLISH"}), "AUTH_REQUIRED", 401
    )


def test_a07_other_users_cannot_see_or_touch_a_publication(
    gh: Api, other_api: Api, other_user: Any
) -> None:
    from tests.a07.helpers import connect_github, seed_default_repo

    save_settings(gh)
    post = text_post(gh, "비공개 글")
    preview = new_preview(gh, post)
    publish_now(gh, post)
    st = status_of(gh, post)
    seed_default_repo(other_user.pk)
    connect_github(other_api)
    save_settings(other_api)
    pid = post["id"]
    assert_error_body(other_api.get(f"{API}/publish/status", post_id=pid), "NOT_FOUND", 404)
    assert_error_body(other_api.get(f"{API}/publish/remote", post_id=pid), "NOT_FOUND", 404)
    assert_error_body(
        other_api.post(f"{API}/publish/previews", {"post_id": pid, "revision": post["revision"]}),
        "NOT_FOUND",
        404,
    )
    assert_error_body(other_api.get(f"{API}/publish/previews/{preview['id']}"), "NOT_FOUND", 404)
    assert_error_body(
        other_api.get(f"{API}/publish/status", post_id=pid, destination_id=st["destination_id"]),
        "NOT_FOUND",
        404,
    )
    history = other_api.get(f"{API}/publish/history", post_id=pid).json()
    assert history == {"items": [], "next_cursor": None}
    own = other_api.get(f"{API}/publish/summary").json()
    assert own["recent"] == [] and own["counts"]["published_current"] == 0
    assert_error_body(
        other_api.post(
            f"{API}/jobs",
            unpublish_request(post, st["destination_id"], st["removable_paths"]),
        ),
        "A07_NOT_PUBLISHED",
        409,
    )
    assert_error_body(
        other_api.post(f"{API}/jobs", publish_request(post, preview)), "NOT_FOUND", 404
    )
    assert status_of(gh, post)["state"] == "PUBLISHED"


def test_a07_query_parameters_are_validated(gh: Api) -> None:
    assert_error_body(gh.get(f"{API}/publish/status"), "VALIDATION_FAILED", 422)
    assert_error_body(gh.get(f"{API}/publish/status", post_id="nope"), "VALIDATION_FAILED", 422)
    assert_error_body(
        gh.get(f"{API}/publish/remote", post_id=str(uuid.uuid4()), destination_id="x"),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(gh.get(f"{API}/publish/history", limit=0), "VALIDATION_FAILED", 422)
    assert_error_body(gh.get(f"{API}/publish/history", cursor="!!"), "VALIDATION_FAILED", 422)
    assert_error_body(gh.get(f"{API}/publish/history", post_id="x"), "VALIDATION_FAILED", 422)
    assert_error_body(gh.put(f"{API}/publish/settings", {}), "VALIDATION_FAILED", 422)
    assert_error_body(gh.get(f"{API}/publish/previews/not-a-uuid"), "NOT_FOUND", 404)

"""A03-R05: home counts (A03-owned definitions), current vs old publication, real queries."""

from __future__ import annotations

import time
import uuid
from typing import Any

from apps.posts import interfaces
from tests.a03.helpers import Api, body_of, create_post, doc_of, fetch, save
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"
DASH = "/api/v1/dashboard"


def test_empty_dashboard(api: Api) -> None:
    """A03-R05: a new user sees zeros and empty lists."""
    assert assert_matches(api.get(DASH), "Dashboard.json") == {
        "total": 0,
        "draft": 0,
        "published_current": 0,
        "recent": [],
        "drafts": [],
    }


def test_counts_follow_their_definitions(api: Api) -> None:
    """A03-R05: total = not trashed (archived in); draft = DRAFT, not trashed/archived;
    overlapping."""
    a = create_post(api, "작성 중")
    b = create_post(api, "완료")
    c = create_post(api, "보관")
    d = create_post(api, "휴지통")
    api.patch(f"{POSTS}/{b['id']}", {"editing_state": "ACTIVE"})
    api.patch(f"{POSTS}/{c['id']}", {"archived": True})
    api.delete(f"{POSTS}/{d['id']}")
    dash = assert_matches(api.get(DASH), "Dashboard.json")
    assert dash["total"] == 3  # trashed excluded, archived included
    assert dash["draft"] == 1  # only "작성 중"
    assert [p["id"] for p in dash["drafts"]] == [a["id"]]
    assert {p["id"] for p in dash["recent"]} == {a["id"], b["id"], c["id"]}  # archived is recent
    api.post(f"{POSTS}/{d['id']}/restore")
    assert body_of(api.get(DASH))["total"] == 4


def test_recent_and_drafts_are_limited_to_five_newest(api: Api) -> None:
    """A03-R05: at most 5 recent and 5 drafts, newest updated_at first."""
    posts = []
    for n in range(7):
        posts.append(create_post(api, f"글 {n}"))
        time.sleep(0.005)
    save(api, posts[0], doc_of("가장 최근에 수정"))
    dash = assert_matches(api.get(DASH), "Dashboard.json")
    assert dash["total"] == dash["draft"] == 7
    assert len(dash["recent"]) == len(dash["drafts"]) == 5
    assert dash["recent"][0]["id"] == posts[0]["id"]
    assert [p["id"] for p in dash["recent"][1:]] == [p["id"] for p in reversed(posts[3:])]
    # flags do not reorder (they leave updated_at alone)
    api.patch(f"{POSTS}/{posts[1]['id']}", {"favorite": True})
    assert [p["id"] for p in body_of(api.get(DASH))["recent"]] == [p["id"] for p in dash["recent"]]


def test_published_current_distinguishes_old_revision(api: Api, user: Any) -> None:
    """A03-R05: published_current counts published_revision == revision; an edit makes it 'old'."""
    post = create_post(api, "발행 글")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("첫 발행본"))
    assert body_of(api.get(DASH))["published_current"] == 0  # never published: real zero
    interfaces.set_published_revision(
        user.pk, pid, 1
    )  # the publish flow reports a verified publication
    dash = assert_matches(api.get(DASH), "Dashboard.json")
    assert dash["published_current"] == 1
    assert fetch(api, post["id"])["published_revision"] == 1

    save(api, post, doc_of("발행 뒤 수정"))
    current = fetch(api, post["id"])
    assert (
        current["revision"] == 2 and current["published_revision"] == 1
    )  # published an old revision
    assert body_of(api.get(DASH))["published_current"] == 0
    interfaces.set_published_revision(user.pk, pid, 2)
    assert body_of(api.get(DASH))["published_current"] == 1
    interfaces.set_published_revision(user.pk, pid, None)  # unpublished
    assert body_of(api.get(DASH))["published_current"] == 0
    with __import__("pytest").raises(Exception) as err:
        interfaces.set_published_revision(user.pk, pid, 9)  # newer than the post
    assert getattr(err.value, "code", "") == "VALIDATION_FAILED"
    api.delete(f"{POSTS}/{post['id']}")
    interfaces.set_published_revision(user.pk, pid, 2)
    assert body_of(api.get(DASH))["published_current"] == 0  # trashed posts are not counted


def test_dashboard_is_per_user(api: Api, other_api: Api) -> None:
    """A03-R05: another user's posts never enter the counts or lists."""
    create_post(other_api, "남의 글")
    assert body_of(api.get(DASH))["total"] == 0
    other_post = create_post(other_api, "남의 두번째")
    assert_error_body(api.get(f"{POSTS}/{other_post['id']}"), "NOT_FOUND", 404)
    assert body_of(other_api.get(DASH))["total"] == 2

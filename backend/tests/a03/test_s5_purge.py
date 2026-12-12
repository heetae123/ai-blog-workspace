"""A03 S5 additions (MODULE_CONTRACTS 19.7): ``begin_post_purge``, ``cancel_post_purge``,
``purge_post``, ``post_purge_state``; restore refusal and sync exclusion of purge-marked posts."""

from __future__ import annotations

import json
import uuid
from typing import Any

from apps.jobs.models import Job
from apps.posts import interfaces
from apps.posts.models import Post, PostReadCache, PostSearchText, PostSnapshot, PostTag
from tests.a03.helpers import Api, connect_drive, create_post, doc_of, fetch, save
from tests.a03.test_sync import later, register_sync
from tests.helpers import assert_error_body, assert_matches

API = "/api/v1"


def _trashed(api: Api, title: str = "삭제 글", *, tags: bool = False) -> dict[str, Any]:
    extra: dict[str, Any] = {}
    if tags:
        tag = api.post(f"{API}/tags", {"name": "태그"})
        assert tag.status_code in (200, 201), tag.content
        extra["tag_ids"] = [json.loads(tag.content)["id"]]
    post = create_post(api, title, **extra)
    save(api, post, doc_of("본문"))
    assert api.delete(f"{API}/posts/{post['id']}").status_code == 204
    return post


def _begin(user: Any, post: dict[str, Any], job: uuid.UUID, revision: int | None = None) -> str:
    return interfaces.begin_post_purge(
        user.pk,
        uuid.UUID(post["id"]),
        revision=post["revision"] if revision is None else revision,
        job_id=job,
    )


def test_a03_s5_begin_marks_a_trashed_post(api: Api, user: Any) -> None:
    post = _trashed(api)
    job = uuid.uuid4()
    assert interfaces.post_purge_state(user.pk, uuid.UUID(post["id"])) is None
    assert _begin(user, post, job) == "MARKED"
    assert interfaces.post_purge_state(user.pk, uuid.UUID(post["id"])) == job
    assert _begin(user, post, job) == "MARKED"  # repeating is fine
    newer = uuid.uuid4()
    assert _begin(user, post, newer) == "MARKED"  # another job overwrites the mark
    assert interfaces.post_purge_state(user.pk, uuid.UUID(post["id"])) == newer


def test_a03_s5_begin_results_without_raising(api: Api, user: Any, other_user: Any) -> None:
    live = create_post(api, "살아 있음")
    assert _begin(user, live, uuid.uuid4()) == "NOT_TRASHED"
    assert interfaces.post_purge_state(user.pk, uuid.UUID(live["id"])) is None
    post = _trashed(api)
    assert _begin(user, post, uuid.uuid4(), revision=post["revision"] + 1) == "REVISION_CHANGED"
    assert interfaces.post_purge_state(user.pk, uuid.UUID(post["id"])) is None
    assert _begin(other_user, post, uuid.uuid4()) == "GONE"  # not the owner's: indistinguishable
    assert (
        interfaces.begin_post_purge(user.pk, uuid.uuid4(), revision=0, job_id=uuid.uuid4())
        == "GONE"
    )
    assert interfaces.post_purge_state(other_user.pk, uuid.UUID(post["id"])) is None


def test_a03_s5_cancel_only_removes_the_mark_of_the_same_job(api: Api, user: Any) -> None:
    post = _trashed(api)
    pid = uuid.UUID(post["id"])
    job = uuid.uuid4()
    _begin(user, post, job)
    interfaces.cancel_post_purge(user.pk, pid, job_id=uuid.uuid4())
    assert interfaces.post_purge_state(user.pk, pid) == job
    interfaces.cancel_post_purge(user.pk, pid, job_id=job)
    assert interfaces.post_purge_state(user.pk, pid) is None
    interfaces.cancel_post_purge(user.pk, pid, job_id=job)  # nothing to remove: no error
    interfaces.cancel_post_purge(user.pk, uuid.uuid4(), job_id=job)  # unknown post: no error


def test_a03_s5_restore_is_refused_while_marked_and_works_after_cancel(api: Api, user: Any) -> None:
    post = _trashed(api)
    job = uuid.uuid4()
    _begin(user, post, job)
    resp = api.post(f"{API}/posts/{post['id']}/restore")
    body = assert_error_body(resp, "A03_POST_TRASHED", 409)
    assert body["details"] == {"reason": "PURGING", "job_id": str(job)}
    assert fetch(api, post["id"])["trashed"] is True
    interfaces.cancel_post_purge(user.pk, uuid.UUID(post["id"]), job_id=job)
    restored = assert_matches(api.post(f"{API}/posts/{post['id']}/restore"), "Post.json")
    assert restored["trashed"] is False


def test_a03_s5_the_mark_is_not_part_of_the_post_schema(api: Api, user: Any) -> None:
    post = _trashed(api)
    _begin(user, post, uuid.uuid4())
    body = assert_matches(api.get(f"{API}/posts/{post['id']}"), "Post.json")
    assert "purge_job_id" not in body
    listing = api.get(f"{API}/posts", trashed="true")
    assert listing.status_code == 200 and "purge_job_id" not in listing.content.decode()


def test_a03_s5_purge_post_requires_the_matching_mark(api: Api, user: Any) -> None:
    post = _trashed(api)
    pid = uuid.UUID(post["id"])
    job = uuid.uuid4()
    assert interfaces.purge_post(user.pk, pid, job_id=job) is False  # unmarked
    assert Post.objects.filter(id=pid).exists()
    _begin(user, post, job)
    assert interfaces.purge_post(user.pk, pid, job_id=uuid.uuid4()) is False  # other job's mark
    assert Post.objects.filter(id=pid).exists()
    assert interfaces.purge_post(user.pk, pid, job_id=job) is True
    assert not Post.objects.filter(id=pid).exists()
    assert interfaces.purge_post(user.pk, pid, job_id=job) is False  # already gone
    assert_error_body(api.get(f"{API}/posts/{post['id']}"), "NOT_FOUND", 404)


def test_a03_s5_purge_post_is_owner_scoped(api: Api, user: Any, other_user: Any) -> None:
    post = _trashed(api)
    job = uuid.uuid4()
    _begin(user, post, job)
    assert interfaces.purge_post(other_user.pk, uuid.UUID(post["id"]), job_id=job) is False
    assert Post.objects.filter(id=post["id"]).exists()


def test_a03_s5_purge_post_removes_every_derived_row(api: Api, user: Any) -> None:
    post = _trashed(api, tags=True)
    pid = uuid.UUID(post["id"])
    # snapshot and search text exist from the saved draft; the read cache is added directly
    assert PostSnapshot.objects.filter(post_id=pid).exists()
    assert PostSearchText.objects.filter(post_id=pid).exists()
    assert PostTag.objects.filter(post_id=pid).exists()
    other = create_post(api, "그대로")
    save(api, other, doc_of("남는 본문"))
    job = uuid.uuid4()
    _begin(user, post, job)
    assert interfaces.purge_post(user.pk, pid, job_id=job)
    assert not PostSnapshot.objects.filter(post_id=pid).exists()
    assert not PostSearchText.objects.filter(post_id=pid).exists()
    assert not PostTag.objects.filter(post_id=pid).exists()
    assert not PostReadCache.objects.filter(post_id=pid).exists()
    assert PostSnapshot.objects.filter(post_id=other["id"]).exists()
    hits = interfaces.search_posts(user.pk, "본문")
    assert [h.id for h in hits] == [uuid.UUID(other["id"])]


def test_a03_s5_marked_posts_are_not_scheduled_for_sync(api: Api, user: Any) -> None:
    marked = _trashed(api, "표시됨")
    twin = _trashed(api, "표시 안 됨")
    _begin(user, marked, uuid.uuid4())
    register_sync(validate=False)
    connect_drive(api)
    assert interfaces.enqueue_due_syncs(later(61)) == 1
    assert [j.post_id for j in Job.objects.filter(kind="DRIVE_SYNC")] == [uuid.UUID(twin["id"])]
    # once the mark is withdrawn the post is eligible again
    mark = interfaces.post_purge_state(user.pk, uuid.UUID(marked["id"]))
    assert mark is not None
    interfaces.cancel_post_purge(user.pk, uuid.UUID(marked["id"]), job_id=mark)
    interfaces.enqueue_due_syncs(later(70))
    assert Job.objects.filter(kind="DRIVE_SYNC", post_id=marked["id"]).count() == 1

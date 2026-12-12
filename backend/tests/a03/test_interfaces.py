"""A03 public interfaces for other modules (13.10): queries, sink hooks, external
documents, rebuild."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from apps.posts import interfaces
from apps.posts.models import Category, Post, PostReadCache, PostSnapshot, Tag
from shared.errors import AppError
from tests.a03.fake_drive import FakeDrive, FakeSink, sync_like_a05
from tests.a03.helpers import (
    Api,
    body_of,
    create_post,
    doc_of,
    document,
    fetch,
    key,
    paragraph,
    save,
)
from tests.helpers import assert_error_body

POSTS = "/api/v1/posts"


def with_assets(*asset_ids: uuid.UUID) -> dict[str, Any]:
    blocks = [
        {"type": "image", "attrs": {"asset_id": str(a), "src": None, "alt": "그림", "title": None}}
        for a in asset_ids
    ]
    return document(paragraph("자산 포함"), *blocks, asset_ids=tuple(str(a) for a in asset_ids))


def test_authorized_post_and_lists(api: Api, other_api: Api, user: Any, other_user: Any) -> None:
    """C03-POST: owner-scoped lookups; trashed handling; list filters."""
    live = create_post(api, "살아있음")
    gone = create_post(api, "휴지통")
    theirs = create_post(other_api, "남의 글")
    api.delete(f"{POSTS}/{gone['id']}")
    summary = interfaces.authorized_post(user.pk, uuid.UUID(live["id"]))
    assert summary.title == "살아있음" and summary.owner_id == user.pk
    assert summary.to_dict() == fetch(api, live["id"])
    assert interfaces.authorized_post(user.pk, uuid.UUID(gone["id"])).trashed is True
    with pytest.raises(AppError) as err:
        interfaces.authorized_post(user.pk, uuid.UUID(gone["id"]), allow_trashed=False)
    assert err.value.code == "A03_POST_TRASHED"
    with pytest.raises(AppError) as err:
        interfaces.authorized_post(user.pk, uuid.UUID(theirs["id"]))
    assert err.value.code == "NOT_FOUND"
    assert [p.id for p in interfaces.list_post_summaries(user.pk)] == [uuid.UUID(live["id"])]
    both = interfaces.list_post_summaries(user.pk, include_trashed=True)
    assert {p.id for p in both} == {uuid.UUID(live["id"]), uuid.UUID(gone["id"])}
    only = interfaces.list_post_summaries(
        user.pk, post_ids=[uuid.UUID(live["id"]), uuid.UUID(theirs["id"])]
    )
    assert [p.id for p in only] == [uuid.UUID(live["id"])]


def test_read_post_meta_and_category_scope(api: Api, user: Any, other_user: Any) -> None:
    """C03-POST (S4): meta for front matter and the category subtree."""
    root = body_of(api.post("/api/v1/categories", {"name": "여행"}))
    kid = body_of(api.post("/api/v1/categories", {"name": "일본", "parent_id": root["id"]}))
    alone = body_of(api.post("/api/v1/categories", {"name": "혼자"}))
    t1 = body_of(api.post("/api/v1/tags", {"name": "zeta"}))
    t2 = body_of(api.post("/api/v1/tags", {"name": "Alpha"}))
    post = create_post(api, "메타 글", category_id=kid["id"], tag_ids=[t1["id"], t2["id"]])
    meta = interfaces.read_post_meta(user.pk, uuid.UUID(post["id"]))
    assert (meta.title, meta.slug, meta.revision) == ("메타 글", post["slug"], 0)
    assert meta.category_path == ("여행", "일본") and meta.tag_names == ("Alpha", "zeta")
    assert meta.created_at.isoformat() == post["created_at"]
    bare = create_post(api, "분류 없음")
    assert interfaces.read_post_meta(user.pk, uuid.UUID(bare["id"])).category_path == ()
    scope = interfaces.category_scope(user.pk, uuid.UUID(root["id"]))
    assert set(scope) == {uuid.UUID(root["id"]), uuid.UUID(kid["id"])} and scope[0] == uuid.UUID(
        root["id"]
    )
    assert interfaces.category_scope(user.pk, uuid.UUID(alone["id"])) == (uuid.UUID(alone["id"]),)
    for other_call in (
        lambda: interfaces.category_scope(other_user.pk, uuid.UUID(root["id"])),
        lambda: interfaces.read_post_meta(other_user.pk, uuid.UUID(post["id"])),
    ):
        with pytest.raises(AppError) as err:
            other_call()
        assert err.value.code == "NOT_FOUND"


def test_asset_sink_is_called_in_every_body_path(api: Api, user: Any) -> None:
    """C03/S3: check_assets then record_usage on draft, import, duplicate; none for
    meta-only changes."""
    sink = FakeSink()
    interfaces.register_asset_usage_sink(sink)
    asset = uuid.uuid4()
    post = create_post(api, "자산 글")
    pid = uuid.UUID(post["id"])
    assert sink.checked == [] and sink.recorded == []  # creating an empty post uses no assets

    save(api, post, with_assets(asset))
    assert sink.checked == [((asset,), "DRAFT")] and sink.recorded == [(pid, 1, (asset,))]
    assert interfaces.post_asset_ids(user.pk, pid) == (asset,)
    save(api, post, with_assets(asset))  # unchanged: not a new revision, no calls
    assert len(sink.checked) == 1
    api.patch(f"{POSTS}/{post['id']}", {"title": "제목만", "base_revision": 1})
    api.delete("/api/v1/tags/" + body_of(api.post("/api/v1/tags", {"name": "곧삭제"}))["id"])
    assert len(sink.checked) == 1 and len(sink.recorded) == 1  # meta-only revisions: no calls

    copy = body_of(api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": key()}))
    assert sink.checked[-1] == ((asset,), "DUPLICATE")
    assert sink.recorded[-1] == (uuid.UUID(copy["id"]), 1, (asset,))
    md = f"# 가져옴\n\n![x](asset://{asset})\n"
    imported = body_of(
        api.post(
            "/api/v1/imports/markdown",
            {"filename": "i.md", "markdown": md, "idempotency_key": key()},
        )
    )
    assert sink.checked[-1][1] == "IMPORT" and sink.recorded[-1][0] == uuid.UUID(
        imported["post"]["id"]
    )
    ack = interfaces.apply_external_document(
        user.pk,
        pid,
        base_revision=2,
        document=doc_of("복원본"),
        origin="VERSION_RESTORE",
        idempotency_key=uuid.uuid4(),
    )
    assert ack.revision == 3 and sink.checked[-1] == ((), "VERSION_RESTORE")
    assert sink.recorded[-1] == (pid, 3, ())


def test_sink_refusal_aborts_the_save(api: Api) -> None:
    """S3: A06_ASSET_NOT_USABLE from check_assets is a 422 and nothing changes (no
    revision, no snapshot)."""
    sink = FakeSink()
    interfaces.register_asset_usage_sink(sink)
    bad = uuid.uuid4()
    sink.refuse.add(bad)
    post = create_post(api, "거부될 글")
    resp = api.put(
        f"{POSTS}/{post['id']}/draft",
        {"base_revision": 0, "document": with_assets(bad), "idempotency_key": key()},
    )
    body = assert_error_body(resp, "A06_ASSET_NOT_USABLE", 422)
    assert body["details"]["asset_ids"] == [str(bad)]
    assert fetch(api, post["id"])["revision"] == 0
    assert list(
        PostSnapshot.objects.filter(post_id=post["id"]).values_list("revision", flat=True)
    ) == [0]
    assert sink.recorded == []
    md = f"![x](asset://{bad})\n"
    resp = api.post(
        "/api/v1/imports/markdown", {"filename": "a.md", "markdown": md, "idempotency_key": key()}
    )
    assert_error_body(resp, "A06_ASSET_NOT_USABLE", 422)
    assert (
        body_of(api.get(POSTS))["items"][0]["id"] == post["id"]
        and len(body_of(api.get(POSTS))["items"]) == 1
    )


def test_apply_external_document(api: Api, user: Any) -> None:
    """C03-DRAFT: apply_external_document is a new revision with base_revision/idempotency rules."""
    post = create_post(api, "복원 대상")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("현재 본문"))
    k = uuid.uuid4()
    ack = interfaces.apply_external_document(
        user.pk,
        pid,
        base_revision=1,
        document=doc_of("옛 버전 본문"),
        origin="VERSION_RESTORE",
        idempotency_key=k,
    )
    assert (ack.revision, ack.changed) == (2, True)
    assert (
        body_of(api.get(f"{POSTS}/{post['id']}/document"))["document"]["doc"]["content"][0][
            "content"
        ][0]["text"]
        == "옛 버전 본문"
    )
    again = interfaces.apply_external_document(
        user.pk,
        pid,
        base_revision=1,
        document=doc_of("옛 버전 본문"),
        origin="VERSION_RESTORE",
        idempotency_key=k,
    )
    assert again == ack
    with pytest.raises(AppError) as err:
        interfaces.apply_external_document(
            user.pk,
            pid,
            base_revision=1,
            document=doc_of("또 다른"),
            origin="ACCEPT_REMOTE",
            idempotency_key=uuid.uuid4(),
        )
    assert err.value.code == "REVISION_CONFLICT" and err.value.details is not None
    assert err.value.details["current_revision"] == 2
    with pytest.raises(AppError) as err:
        interfaces.apply_external_document(
            user.pk,
            pid,
            base_revision=2,
            document=doc_of("x"),
            origin="DRAFT",  # type: ignore[arg-type]
            idempotency_key=uuid.uuid4(),
        )
    assert err.value.code == "VALIDATION_FAILED"
    api.delete(f"{POSTS}/{post['id']}")
    with pytest.raises(AppError) as err:
        interfaces.apply_external_document(
            user.pk,
            pid,
            base_revision=2,
            document=doc_of("휴지통"),
            origin="ACCEPT_REMOTE",
            idempotency_key=uuid.uuid4(),
        )
    assert err.value.code == "A03_POST_TRASHED"


def test_read_snapshot_returns_snapshot_or_cache_or_none(api: Api, user: Any) -> None:
    """C03-DRAFT: read_snapshot(revision) finds a kept snapshot or the same-revision cache."""
    drive = FakeDrive()
    post = create_post(api, "스냅샷 조회")
    pid = uuid.UUID(post["id"])
    save(api, post, doc_of("첫 본문"))
    first = interfaces.read_snapshot(user.pk, pid, 1)
    assert first is not None and first.source == "DB" and first.revision == 1
    assert interfaces.read_snapshot(user.pk, pid, 2) is None
    sync_like_a05(user.pk, pid, drive)
    cached = interfaces.read_snapshot(user.pk, pid, 1)
    assert cached is not None and cached.source == "VERIFIED_CACHE" and cached.verified_at
    save(api, post, doc_of("둘째 본문"))
    still = interfaces.read_snapshot(user.pk, pid, 1)  # the cache keeps the last verified revision
    assert still is not None and still.source == "VERIFIED_CACHE"
    assert interfaces.read_snapshot(user.pk, pid, 2) is not None
    doc = interfaces.read_document(user.pk, pid)
    assert doc.revision == 2 and doc.source == "DB"


def test_restore_from_original_rebuilds_post_from_drive_file(api: Api, user: Any) -> None:
    """13.4: after a DB loss the post, category, tags, cache and search text come back
    from the file."""
    drive = FakeDrive()
    root = body_of(api.post("/api/v1/categories", {"name": "개발"}))
    kid = body_of(api.post("/api/v1/categories", {"name": "백엔드", "parent_id": root["id"]}))
    tag = body_of(api.post("/api/v1/tags", {"name": "복구"}))
    post = create_post(api, "복구될 글", category_id=kid["id"], tag_ids=[tag["id"]])
    pid = uuid.UUID(post["id"])
    api.patch(f"{POSTS}/{post['id']}", {"favorite": True, "editing_state": "ACTIVE"})
    save(api, post, doc_of("DB 없이도 남는 본문"))  # flags are stored with the revision's meta
    sync_like_a05(user.pk, pid, drive)
    before = fetch(api, post["id"])
    content, file_id = drive.files[pid]
    original = json.loads(content)
    ref = interfaces.ExternalRef(file_id, "f" * 64, datetime.now(UTC))

    # simulate losing the database rows (DB restore from an old backup)
    Post.objects.filter(id=pid).delete()
    Tag.objects.filter(owner_id=user.pk).delete()
    Category.objects.filter(owner_id=user.pk, parent__isnull=False).delete()
    Category.objects.filter(owner_id=user.pk).delete()
    assert api.get(f"{POSTS}/{post['id']}").status_code == 404

    restored = interfaces.restore_from_original(user.pk, original, ref)
    assert restored is not None and restored.id == pid
    after = fetch(api, post["id"])
    for field in (
        "title",
        "slug",
        "revision",
        "content_hash",
        "favorite",
        "editing_state",
        "created_at",
    ):
        assert after[field] == before[field], field
    assert after["synced_revision"] == before["revision"] and after["trashed"] is False
    cats = {c["name"]: c for c in body_of(api.get("/api/v1/categories"))["items"]}
    assert (
        cats["백엔드"]["parent_id"] == cats["개발"]["id"]
        and after["category_id"] == cats["백엔드"]["id"]
    )
    tags = body_of(api.get("/api/v1/tags"))["items"]
    assert [t["name"] for t in tags] == ["복구"] and after["tag_ids"] == [tags[0]["id"]]
    snap = body_of(api.get(f"{POSTS}/{post['id']}/document"))
    assert snap["source"] == "VERIFIED_CACHE" and snap["revision"] == before["revision"]
    assert [p["id"] for p in body_of(api.get(POSTS, q="DB 없이도"))["items"]] == [post["id"]]
    assert PostReadCache.objects.get(post_id=pid).external_ref["file_id"] == file_id
    # an existing post is never touched
    assert interfaces.restore_from_original(user.pk, original, ref) is None
    # reusing existing categories/tags by name on a second rebuild into a fresh id
    other = dict(original)
    other["post_id"] = str(uuid.uuid4())
    other["meta"] = {**original["meta"], "slug": before["slug"]}
    again = interfaces.restore_from_original(user.pk, other, ref)
    assert again is not None and again.slug != before["slug"]
    assert (
        Category.objects.filter(owner_id=user.pk).count() == 2
        and Tag.objects.filter(owner_id=user.pk).count() == 1
    )


def test_restore_from_original_rejects_malformed_files(user: Any) -> None:
    """13.4: a file that is not a PostOriginal (or whose hash does not match) is 422,
    nothing created."""
    ref = interfaces.ExternalRef("f", "0" * 64, datetime.now(UTC))
    for bad in ({}, {"format": "x"}, {"format": "aibw.post-original", "format_version": 2}):
        with pytest.raises(AppError) as err:
            interfaces.restore_from_original(user.pk, bad, ref)
        assert err.value.code == "VALIDATION_FAILED"
    assert Post.objects.count() == 0


def test_isolation_between_owners_in_interfaces(
    api: Api, other_api: Api, user: Any, other_user: Any
) -> None:
    """AUD-06: Drive-facing interfaces never touch another owner's post."""
    post = create_post(other_api, "남의 글")
    save(other_api, post, doc_of("비공개"))
    pid = uuid.UUID(post["id"])
    calls = [
        lambda: interfaces.read_document(user.pk, pid),
        lambda: interfaces.read_snapshot(user.pk, pid, 1),
        lambda: interfaces.build_original(user.pk, pid, 1),
        lambda: interfaces.pin_snapshot(user.pk, pid, 1),
        lambda: interfaces.prepare_sync(user.pk, pid, 1),
        lambda: interfaces.post_asset_ids(user.pk, pid),
        lambda: interfaces.set_published_revision(user.pk, pid, 1),
        lambda: interfaces.write_draft(
            user.pk, pid, base_revision=1, document=doc_of("침입"), idempotency_key=uuid.uuid4()
        ),
    ]
    for call in calls:
        with pytest.raises(AppError) as err:
            call()
        assert err.value.code == "NOT_FOUND"
    assert interfaces.sync_overview(user.pk) == interfaces.SyncOverview(0, 0)
    assert fetch(other_api, post["id"])["revision"] == 1


def test_a03_r05_sink_receives_node_kinds_per_asset(api: Api) -> None:
    """S3/15.5: A03 tells the sink which node types use each asset (image vs attachment)."""
    sink = FakeSink()
    interfaces.register_asset_usage_sink(sink)
    img, att = uuid.uuid4(), uuid.uuid4()
    doc = document(
        paragraph("종류"),
        {"type": "image", "attrs": {"asset_id": str(img), "src": None, "alt": "", "title": None}},
        {"type": "attachment", "attrs": {"asset_id": str(att), "name": "첨부"}},
        asset_ids=(str(img), str(att)),
    )
    post = create_post(api, "종류")
    save(api, post, doc)
    assert sink.node_kinds[-1] == {img: frozenset({"image"}), att: frozenset({"attachment"})}

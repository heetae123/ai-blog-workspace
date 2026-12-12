"""A06-R02/R04: usage records through A03's flow (15.5), delete rules (15.6), lists (15.6)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.assets import interfaces as assets
from apps.assets.models import Asset, AssetUsage
from apps.assets.usage import SINK
from apps.drive.adapters import fake_drive
from apps.jobs.models import Job
from apps.posts.interfaces import UsageOrigin
from tests.a03.helpers import Api, body_of, create_post, doc_of, key, save
from tests.a05.helpers import connect_drive, run_jobs
from tests.a06.helpers import (
    API,
    get_asset,
    pdf,
    png,
    put_asset,
    usage_of,
    with_asset_nodes,
)
from tests.helpers import assert_error_body, assert_matches

POSTS = f"{API}/posts"


def post_using(api: Api, *asset_ids: str, title: str = "글") -> dict[str, Any]:
    post = create_post(api, title)
    save(api, post, with_asset_nodes(*asset_ids))
    return post


def delete(api: Api, asset_id: str, permanent: bool = False) -> Any:
    return api.delete(f"{API}/assets/{asset_id}" + ("?permanent=true" if permanent else ""))


def test_a06_r02_usage_is_recorded_when_a_post_is_saved(api: Api) -> None:
    """15.5: saving a body that references the asset creates the usage record in the same
    transaction; GET /assets/{id}/usage and the counters show it."""
    asset = put_asset(api, "a.png", png())
    other = put_asset(api, "b.png", png(3, 3))
    post = post_using(api, asset["id"], title="그림 글")
    report = usage_of(api, asset["id"])
    assert report["posts"] == [
        {
            "post_id": post["id"],
            "title": "그림 글",
            "trashed": False,
            "current": True,
            "revision": 1,
        }
    ]
    assert report["references"] == [] and report["trashable"] is False
    assert get_asset(api, asset["id"])["usage_count"] == 1
    assert get_asset(api, other["id"])["usage_count"] == 0
    assert usage_of(api, other["id"])["trashable"] is True
    row = AssetUsage.objects.get(asset_id=asset["id"])
    assert (row.first_revision, row.last_revision, row.current) == (1, 1, True)


def test_a06_r02_attachment_nodes_are_usage_too_and_revisions_track_history(api: Api) -> None:
    """15.5: last_revision follows the post; dropping the asset keeps history with current=false
    and unblocks trashing."""
    asset = put_asset(api, "d.pdf", pdf())
    post = create_post(api, "첨부")
    save(api, post, with_asset_nodes(asset["id"], kind="attachment"))
    changed = with_asset_nodes(asset["id"], kind="attachment")
    changed["doc"]["content"][0]["content"][0]["text"] = "고침"
    save(api, post, changed)  # a second revision, still used
    row = AssetUsage.objects.get(asset_id=asset["id"])
    assert (row.first_revision, row.last_revision, row.current) == (1, 2, True)
    assert_error_body(delete(api, asset["id"]), "A06_ASSET_IN_USE", 409)
    save(api, post, doc_of("자산 없음"))
    row.refresh_from_db()
    assert (row.last_revision, row.current) == (2, False)
    report = usage_of(api, asset["id"])
    assert report["posts"][0]["current"] is False and report["posts"][0]["revision"] == 2
    assert report["trashable"] is True and get_asset(api, asset["id"])["usage_count"] == 0
    assert delete(api, asset["id"]).status_code == 204
    save(api, post, doc_of("다시"))  # the history row remains; nothing breaks
    assert AssetUsage.objects.filter(asset_id=asset["id"]).count() == 1


def test_a06_r02_in_use_delete_is_409_with_details(api: Api) -> None:
    asset = put_asset(api, "a.png", png())
    posts = [post_using(api, asset["id"], title=f"글 {i}") for i in range(3)]
    err = assert_error_body(delete(api, asset["id"]), "A06_ASSET_IN_USE", 409)
    assert err["details"]["post_count"] == 3
    assert set(err["details"]["post_ids"]) == {p["id"] for p in posts}
    assert err["details"]["reference_ids"] == []
    assert get_asset(api, asset["id"])["trashed"] is False
    for post in posts:
        save(api, post, doc_of("비움"))
    assert delete(api, asset["id"]).status_code == 204


def test_a06_trashed_post_still_counts_as_usage(api: Api) -> None:
    """15.5: a post in the trash keeps its assets in use (restoring the post must work)."""
    asset = put_asset(api, "a.png", png())
    post = post_using(api, asset["id"])
    assert api.delete(f"{POSTS}/{post['id']}").status_code == 204
    report = usage_of(api, asset["id"])
    assert report["posts"][0]["trashed"] is True and report["posts"][0]["current"] is True
    assert_error_body(delete(api, asset["id"]), "A06_ASSET_IN_USE", 409)


def test_a06_r04_unusable_assets_are_refused_when_saving_a_post(api: Api, other_api: Api) -> None:
    """15.5: missing, foreign and trashed assets: 422 A06_ASSET_NOT_USABLE, post unchanged."""
    foreign = put_asset(other_api, "f.png", png(9, 9))
    trashed = put_asset(api, "t.png", png(8, 8))
    delete(api, trashed["id"])
    missing = str(uuid.uuid4())
    post = create_post(api, "거부")
    for bad, reason in (
        (missing, "NOT_FOUND"),
        (foreign["id"], "NOT_FOUND"),
        (trashed["id"], "TRASHED"),
    ):
        resp = api.put(
            f"{POSTS}/{post['id']}/draft",
            {"base_revision": 0, "document": with_asset_nodes(bad), "idempotency_key": key()},
        )
        err = assert_error_body(resp, "A06_ASSET_NOT_USABLE", 422)
        assert err["details"]["asset_ids"] == [bad] and err["details"]["reasons"] == [reason]
    current = body_of(api.get(f"{POSTS}/{post['id']}"))
    assert current["revision"] == 0
    assert AssetUsage.objects.count() == 0
    assert get_asset(other_api, foreign["id"])["usage_count"] == 0  # nothing leaked


def test_a06_usage_through_duplicate_and_import(api: Api) -> None:
    """15.5: duplicate and Markdown import call the sink with their own origins."""
    asset = put_asset(api, "a.png", png())
    post = post_using(api, asset["id"])
    copy = assert_matches(
        api.post(f"{POSTS}/{post['id']}/duplicate", {"idempotency_key": key()}), "Post.json", 201
    )
    imported = api.post(
        f"{API}/imports/markdown",
        {
            "filename": "n.md",
            "markdown": f"# 가져옴\n\n![x](asset://{asset['id']})\n",
            "idempotency_key": key(),
        },
    )
    assert imported.status_code == 201, imported.content
    assert get_asset(api, asset["id"])["usage_count"] == 3
    assert {u["post_id"] for u in usage_of(api, asset["id"])["posts"]} >= {post["id"], copy["id"]}
    gone = str(uuid.uuid4())
    bad = api.post(
        f"{API}/imports/markdown",
        {
            "filename": "n.md",
            "markdown": f"# 틀림\n\n![x](asset://{gone})\n",
            "idempotency_key": key(),
        },
    )
    assert_error_body(bad, "A06_ASSET_NOT_USABLE", 422)


def test_a06_metadata_only_revisions_do_not_touch_usage(api: Api) -> None:
    asset = put_asset(api, "a.png", png())
    post = post_using(api, asset["id"])
    patched = api.patch(f"{POSTS}/{post['id']}", {"title": "새 제목", "base_revision": 1})
    assert patched.status_code == 200 and body_of(patched)["revision"] == 2
    row = AssetUsage.objects.get(asset_id=asset["id"])
    assert (row.last_revision, row.current) == (1, True)
    assert usage_of(api, asset["id"])["posts"][0]["title"] == "새 제목"


def test_a06_restore_origins_are_lenient(user: Any, other_user: Any, api: Api) -> None:
    """15.5: version restore / accept remote / rebuild reject only foreign assets; missing ones
    pass (broken-image placeholder) and trashed ones are taken out of the trash by record_usage."""
    own = put_asset(api, "a.png", png())
    delete(api, own["id"])
    missing = uuid.uuid4()
    foreign = Asset.objects.create(
        owner=other_user,
        title="f",
        file_name="f.png",
        kind="IMAGE",
        mime="image/png",
        size=1,
        sha256="a" * 64,
    )
    lenient: list[UsageOrigin] = ["VERSION_RESTORE", "ACCEPT_REMOTE", "REBUILD"]
    strict: list[UsageOrigin] = ["DRAFT", "IMPORT", "DUPLICATE"]
    for origin in lenient:
        SINK.check_assets(user.pk, [uuid.UUID(own["id"]), missing], origin=origin)
        with pytest.raises(Exception) as caught:
            SINK.check_assets(user.pk, [foreign.id], origin=origin)
        assert getattr(caught.value, "code", "") == "A06_ASSET_NOT_USABLE"
    for origin in strict:
        with pytest.raises(Exception) as caught:
            SINK.check_assets(user.pk, [uuid.UUID(own["id"])], origin=origin)
        assert caught.value.details["reasons"] == ["TRASHED"]  # type: ignore[attr-defined]
    post_id = uuid.uuid4()
    SINK.record_usage(user.pk, post_id, 4, [uuid.UUID(own["id"]), missing])
    revived = get_asset(api, own["id"])
    assert revived["trashed"] is False and revived["usage_count"] == 1
    assert AssetUsage.objects.filter(post_id=post_id).count() == 1  # the missing one is skipped
    SINK.record_usage(user.pk, post_id, 4, [uuid.UUID(own["id"])])  # re-calling is safe
    assert AssetUsage.objects.filter(post_id=post_id).count() == 1


def test_a06_trash_restore_and_the_trash_list(api: Api) -> None:
    asset = put_asset(api, "a.png", png())
    keep = put_asset(api, "b.png", png(3, 3))
    assert delete(api, asset["id"]).status_code == 204
    assert delete(api, asset["id"]).status_code == 204  # already trashed: still 204
    trashed = get_asset(api, asset["id"])
    assert trashed["trashed"] is True and trashed["trashed_at"] and trashed["publishable"] is False
    live = assert_matches(api.get(f"{API}/assets"), "AssetPage.json")["items"]
    assert [a["id"] for a in live] == [keep["id"]]
    in_trash = assert_matches(api.get(f"{API}/assets", trashed="true"), "AssetPage.json")["items"]
    assert [a["id"] for a in in_trash] == [asset["id"]]
    back = assert_matches(api.post(f"{API}/assets/{asset['id']}/restore"), "Asset.json")
    assert back["trashed"] is False and back["trashed_at"] is None
    again = assert_matches(api.post(f"{API}/assets/{asset['id']}/restore"), "Asset.json")
    assert again["trashed"] is False  # 200 also when it was not trashed


def test_a06_permanent_delete_rules(connected: Api, user: Any, tmp_path: Any) -> None:
    """15.6: trashed only; usage re-checked; the Drive copy goes to the Drive trash first; a Drive
    failure removes nothing; rows, history and the local file go last."""
    asset = put_asset(connected, "a.png", png())
    run_jobs()
    assert get_asset(connected, asset["id"])["state"] == "READY"
    row = Asset.objects.get(pk=asset["id"])
    assert fake_drive.file_ids(user.pk, kind="asset") == [row.drive_file_id]
    assert_error_body(delete(connected, asset["id"], True), "A06_ASSET_NOT_TRASHED", 409)
    post = post_using(connected, asset["id"])
    assert_error_body(delete(connected, asset["id"]), "A06_ASSET_IN_USE", 409)
    save(connected, post, doc_of("비움"))
    assert delete(connected, asset["id"]).status_code == 204
    blob = tmp_path / "assets" / "blobs" / str(row.owner_id) / row.sha256[:2] / row.sha256
    assert blob.exists()

    fake_drive.inject_fault(user.pk, "trash_file", "AUTH")
    assert_error_body(delete(connected, asset["id"], True), "A10_CONNECTION_REAUTH_REQUIRED", 409)
    assert Asset.objects.filter(pk=asset["id"]).exists() and blob.exists()
    assert AssetUsage.objects.filter(asset_id=asset["id"]).exists()
    assert fake_drive.file_ids(user.pk, kind="asset") == [row.drive_file_id]

    connect_drive(connected)
    assert delete(connected, asset["id"], True).status_code == 204
    assert not Asset.objects.filter(pk=asset["id"]).exists() and not blob.exists()
    assert not AssetUsage.objects.filter(asset_id=asset["id"]).exists()
    assert fake_drive.file_ids(user.pk, kind="asset") == []
    assert_error_body(delete(connected, asset["id"], True), "NOT_FOUND", 404)


def test_a06_permanent_delete_waits_for_an_active_upload(connected: Api) -> None:
    """15.6: an ASSET_UPLOAD that is still pending blocks permanent deletion
    (A06_ASSET_IN_USE, reason UPLOAD_ACTIVE) but not trashing."""
    asset = put_asset(connected, "a.png", png())
    assert Job.objects.filter(kind="ASSET_UPLOAD", state="PENDING").count() == 1
    assert delete(connected, asset["id"]).status_code == 204
    err = assert_error_body(delete(connected, asset["id"], True), "A06_ASSET_IN_USE", 409)
    assert err["details"]["reason"] == "UPLOAD_ACTIVE"
    run_jobs()  # the in-flight upload finishes regardless of the trash
    assert get_asset(connected, asset["id"])["state"] == "READY"
    assert delete(connected, asset["id"], True).status_code == 204


def test_a06_permanent_delete_without_a_drive_copy(api: Api, tmp_path: Any) -> None:
    asset = put_asset(api, "a.png", png())
    delete(api, asset["id"])
    assert delete(api, asset["id"], True).status_code == 204
    assert not Asset.objects.exists()
    assert not (tmp_path / "assets" / "blobs").exists() or not any(
        p.is_file() for p in (tmp_path / "assets" / "blobs").rglob("*")
    )


def test_a06_asset_list_filters_and_paging(api: Api) -> None:
    """15.6: kind, q (title and file name, normalised), unused, trashed; newest first; cursor
    bound to its filters."""
    ids = []
    for i in range(5):
        ids.append(put_asset(api, f"Photo{i}.png", png(2 + i, 2), title=f"사진 {i}")["id"])
    doc = put_asset(api, "report.pdf", pdf(), title="분기 보고서")
    used = post_using(api, ids[0])
    assert used
    page = assert_matches(api.get(f"{API}/assets", limit=2), "AssetPage.json")
    assert [a["id"] for a in page["items"]] == [doc["id"], ids[4]] and page["next_cursor"]
    second = assert_matches(
        api.get(f"{API}/assets", limit=2, cursor=page["next_cursor"]), "AssetPage.json"
    )
    assert [a["id"] for a in second["items"]] == [ids[3], ids[2]]
    seen = [a["id"] for a in page["items"] + second["items"]]
    last = assert_matches(
        api.get(f"{API}/assets", limit=2, cursor=second["next_cursor"]), "AssetPage.json"
    )
    assert last["next_cursor"] is None and [a["id"] for a in last["items"]] == [ids[1], ids[0]]
    assert len(set(seen)) == 4
    assert_error_body(
        api.get(f"{API}/assets", limit=2, cursor=page["next_cursor"], kind="IMAGE"),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(api.get(f"{API}/assets", cursor="garbage"), "VALIDATION_FAILED", 422)

    def listed(**params: Any) -> list[str]:
        return [
            a["id"]
            for a in assert_matches(api.get(f"{API}/assets", **params), "AssetPage.json")["items"]
        ]

    assert listed(kind="FILE") == [doc["id"]]
    assert set(listed(kind="IMAGE")) == set(ids)
    assert listed(q="보고서") == [doc["id"]]
    assert listed(q="REPORT.PDF") == [doc["id"]]
    assert listed(q="photo3") == [ids[3]]
    assert listed(q="사진 report") == []  # every word must match somewhere
    assert listed(q="사진 photo2") == [ids[2]]
    assert listed(q="%") == [] and listed(q="_") == []
    assert ids[0] not in listed(unused="true") and ids[1] in listed(unused="true")
    for bad in (
        {"limit": 0},
        {"limit": 101},
        {"limit": "x"},
        {"kind": "VIDEO"},
        {"q": "x" * 101},
        {"trashed": "maybe"},
    ):
        assert_error_body(api.get(f"{API}/assets", **bad), "VALIDATION_FAILED", 422)


def test_a06_rename_asset(api: Api) -> None:
    asset = put_asset(api, "a.png", png())
    renamed = assert_matches(
        api.patch(f"{API}/assets/{asset['id']}", {"title": "새 이름"}), "Asset.json"
    )
    assert (
        renamed["title"] == "새 이름"
        and renamed["file_name"] == "a.png"
        and renamed["hash"] == asset["hash"]
    )
    found = assert_matches(api.get(f"{API}/assets", q="새 이름"), "AssetPage.json")["items"]
    assert [a["id"] for a in found] == [asset["id"]]
    for bad in (
        {"title": ""},
        {"title": "x" * 256},
        {},
        {"title": "ok", "size": 1},
        {"file_name": "x"},
    ):
        assert_error_body(api.patch(f"{API}/assets/{asset['id']}", bad), "VALIDATION_FAILED", 422)
    assert_error_body(
        api.patch(f"{API}/assets/{asset['id']}", {"title": "x"}, csrf=False), "CSRF_FAILED", 403
    )


def test_a06_state_changing_asset_routes_need_csrf_and_login(api: Api) -> None:
    asset = put_asset(api, "a.png", png())
    for call in (
        lambda c: c.delete(f"{API}/assets/{asset['id']}", csrf=False),
        lambda c: c.post(f"{API}/assets/{asset['id']}/restore", csrf=False),
    ):
        assert_error_body(call(api), "CSRF_FAILED", 403)
    anonymous = Api()
    for resp in (
        anonymous.get(f"{API}/assets"),
        anonymous.get(f"{API}/assets/{asset['id']}"),
        anonymous.get(f"{API}/assets/{asset['id']}/usage"),
        anonymous.delete(f"{API}/assets/{asset['id']}", csrf=False),
    ):
        assert_error_body(resp, "AUTH_REQUIRED", 401)
    assert get_asset(api, asset["id"])["trashed"] is False


def test_a06_interface_usage_summary_and_release(api: Api, user: Any) -> None:
    """15.7 / 19.7: post_usage_summary counts current uses, assets only this post uses and
    reference links; release_post_usage clears usage and links, never the assets."""
    shared = put_asset(api, "s.png", png(2, 2))
    solo = put_asset(api, "o.png", png(3, 3))
    post = post_using(api, shared["id"], solo["id"], title="하나")
    post_using(api, shared["id"], title="둘")
    reference = assert_matches(
        api.post(f"{API}/references", {"type": "URL", "title": "r", "url": "https://a.example/x"}),
        "Reference.json",
        201,
    )
    assert (
        api.post(f"{POSTS}/{post['id']}/references", {"reference_id": reference["id"]}).status_code
        == 204
    )
    summary = assets.post_usage_summary(user.pk, uuid.UUID(post["id"]))
    assert (summary.asset_usages, summary.exclusive_assets, summary.reference_links) == (2, 1, 1)
    assets.release_post_usage(user.pk, uuid.UUID(post["id"]))
    summary = assets.post_usage_summary(user.pk, uuid.UUID(post["id"]))
    assert (summary.asset_usages, summary.exclusive_assets, summary.reference_links) == (0, 0, 0)
    assert get_asset(api, shared["id"])["usage_count"] == 1  # the other post still uses it
    assert get_asset(api, solo["id"])["id"] == solo["id"]  # assets are never deleted
    assert delete(api, solo["id"]).status_code == 204
    other_owner = uuid.uuid4()
    assert assets.post_usage_summary(other_owner, uuid.UUID(post["id"])).asset_usages == 0


def test_a06_r04_permanent_delete_rechecks_under_lock_before_trashing_drive(
    connected: Api, user: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A restore between the unlocked pre-check and the delete must not leave a live asset whose
    Drive copy was already trashed."""
    from apps.assets import service

    asset = put_asset(connected, "a.png", png())
    run_jobs()
    row = Asset.objects.get(pk=asset["id"])
    delete(connected, asset["id"])
    real = service.upload_active

    def restore_then_check(a: Asset) -> bool:
        Asset.objects.filter(pk=a.pk).update(trashed=False)  # the user restores in the gap
        return real(a)

    monkeypatch.setattr(service, "upload_active", restore_then_check)
    assert_error_body(delete(connected, asset["id"], True), "A06_ASSET_NOT_TRASHED", 409)
    assert Asset.objects.filter(pk=asset["id"]).exists()
    assert fake_drive.file_ids(user.pk, kind="asset") == [row.drive_file_id]


def test_a06_r05_file_asset_in_image_node_is_refused(api: Api) -> None:
    """15.5: a FILE asset in an `image` node -> 422 A06_ASSET_NOT_USABLE / KIND_MISMATCH;
    image in image and PDF in attachment keep working."""
    doc_file = put_asset(api, "d.pdf", pdf())
    img = put_asset(api, "i.png", png())
    post = create_post(api, "종류")
    resp = api.put(
        f"{POSTS}/{post['id']}/draft",
        {
            "base_revision": 0,
            "document": with_asset_nodes(doc_file["id"]),
            "idempotency_key": key(),
        },
    )
    err = assert_error_body(resp, "A06_ASSET_NOT_USABLE", 422)
    assert err["details"]["asset_ids"] == [doc_file["id"]]
    assert err["details"]["reasons"] == ["KIND_MISMATCH"]
    assert body_of(api.get(f"{POSTS}/{post['id']}"))["revision"] == 0
    assert AssetUsage.objects.count() == 0
    save(api, post, with_asset_nodes(img["id"]))
    save(api, post, with_asset_nodes(doc_file["id"], kind="attachment"))
    assert get_asset(api, doc_file["id"])["usage_count"] == 1


def test_a06_r05_kind_mismatch_in_sink_and_lenient_origins(user: Any) -> None:
    """The sink refuses FILE-in-image for strict origins and passes restore-type origins."""
    asset = Asset.objects.create(
        owner=user,
        title="d",
        file_name="d.pdf",
        kind="FILE",
        mime="application/pdf",
        size=1,
        sha256="b" * 64,
    )
    image_use = {asset.id: frozenset({"image"})}
    for origin in ("DRAFT", "IMPORT", "DUPLICATE"):
        with pytest.raises(Exception) as caught:
            SINK.check_assets(user.pk, [asset.id], origin=origin, node_kinds=image_use)
        assert caught.value.details["reasons"] == ["KIND_MISMATCH"]  # type: ignore[attr-defined]
    attach_use = {asset.id: frozenset({"attachment"})}
    SINK.check_assets(user.pk, [asset.id], origin="DRAFT", node_kinds=attach_use)
    SINK.check_assets(user.pk, [asset.id], origin="DRAFT")
    SINK.check_assets(user.pk, [asset.id], origin="REBUILD", node_kinds=image_use)

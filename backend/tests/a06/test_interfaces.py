"""A06-R05 (publish preparation) and the other public functions of apps/assets/interfaces.py (15.7),
plus the rebuild command."""

from __future__ import annotations

import io
import uuid
from typing import Any

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.assets import interfaces as assets
from apps.assets.models import Asset, AssetUsage
from apps.posts import registry
from shared.errors import AppError
from tests.a03.helpers import Api, create_post, save
from tests.a06.helpers import API, gif, jpeg, pdf, png, put_asset, with_asset_nodes


def ids(*values: str) -> list[uuid.UUID]:
    return [uuid.UUID(v) for v in values]


def test_a06_r05_prepare_publish_assets_names_and_order(user: Any, api: Api) -> None:
    """15.7: publish_name = <sha256[:16]>-<safe name>.<ext>; sorted; one entry per asset."""
    photo = put_asset(api, "My Photo_01.JPEG", jpeg())
    korean = put_asset(api, "사진.png", png())
    wide = put_asset(api, "ＦＵＬＬ Ｗｉｄｔｈ-Éé.gif", gif())
    long_name = put_asset(api, ("a" * 60) + ".pdf", pdf())
    text = put_asset(api, "notes.txt", b"hello")
    prepared = assets.prepare_publish_assets(
        user.pk,
        ids(photo["id"], korean["id"], wide["id"], long_name["id"], text["id"], photo["id"]),
    )
    names = {p.asset_id: p.publish_name for p in prepared}
    assert names[uuid.UUID(photo["id"])] == f"{photo['hash'][:16]}-my-photo-01.jpg"
    assert names[uuid.UUID(korean["id"])] == f"{korean['hash'][:16]}-file.png"
    assert names[uuid.UUID(wide["id"])] == f"{wide['hash'][:16]}-full-width-ee.gif"
    assert names[uuid.UUID(long_name["id"])] == f"{long_name['hash'][:16]}-{'a' * 40}.pdf"
    assert names[uuid.UUID(text["id"])] == f"{text['hash'][:16]}-notes.txt"
    assert len(prepared) == 5  # the duplicate id is collapsed
    assert [p.publish_name for p in prepared] == sorted(p.publish_name for p in prepared)
    by_id = {p.asset_id: p for p in prepared}
    first = by_id[uuid.UUID(photo["id"])]
    assert (first.kind, first.mime, first.size, first.sha256) == (
        "IMAGE",
        "image/jpeg",
        photo["size"],
        photo["hash"],
    )
    assert by_id[uuid.UUID(text["id"])].kind == "FILE"
    assert assets.prepare_publish_assets(user.pk, []) == []
    again = assets.prepare_publish_assets(user.pk, ids(photo["id"]))
    assert again[0].publish_name == first.publish_name  # stable for every publication


def test_a06_r05_prepare_publish_assets_refuses_unusable_assets(
    user: Any, api: Api, other_api: Api, settings: Any
) -> None:
    """15.7: trashed, foreign, missing and over-25-MiB assets are refused with A06_ASSET_NOT_USABLE
    (details name every offender and its reason)."""
    ok = put_asset(api, "ok.png", png(2, 2))
    trashed = put_asset(api, "t.png", png(3, 3))
    api.delete(f"{API}/assets/{trashed['id']}")
    foreign = put_asset(other_api, "f.png", png(4, 4))
    big = put_asset(api, "big.pdf", pdf() + b"x" * 200)
    settings.AIBW_PUBLISH_ASSET_MAX_BYTES = 100
    missing = str(uuid.uuid4())
    with pytest.raises(AppError) as caught:
        assets.prepare_publish_assets(
            user.pk, ids(ok["id"], trashed["id"], foreign["id"], big["id"], missing)
        )
    err = caught.value
    assert err.code == "A06_ASSET_NOT_USABLE" and err.http_status == 422
    assert err.details is not None
    reasons = dict(zip(err.details["asset_ids"], err.details["reasons"], strict=True))
    assert reasons == {
        trashed["id"]: "TRASHED",
        foreign["id"]: "NOT_FOUND",
        big["id"]: "TOO_LARGE",
        missing: "NOT_FOUND",
    }
    assert get_publishable(api, big["id"]) is False and get_publishable(api, ok["id"]) is True
    settings.AIBW_PUBLISH_ASSET_MAX_BYTES = 25 * 1024 * 1024
    assert get_publishable(api, big["id"]) is True


def get_publishable(api: Api, asset_id: str) -> bool:
    return bool(api.get(f"{API}/assets/{asset_id}").json()["publishable"])


def test_a06_interface_authorized_asset_and_list_assets(
    user: Any, other_user: Any, api: Api, other_api: Api
) -> None:
    mine = put_asset(api, "a.png", png())
    gone = put_asset(api, "b.png", png(3, 3))
    api.delete(f"{API}/assets/{gone['id']}")
    foreign = put_asset(other_api, "c.png", png(4, 4))
    view = assets.authorized_asset(user.pk, uuid.UUID(mine["id"]))
    assert (
        view.id == uuid.UUID(mine["id"]) and view.owner_id == user.pk and view.hash == mine["hash"]
    )
    assert view.to_dict() == api.get(f"{API}/assets/{mine['id']}").json()
    with pytest.raises(AppError) as trashed:
        assets.authorized_asset(user.pk, uuid.UUID(gone["id"]))
    assert trashed.value.code == "A06_ASSET_NOT_USABLE"
    assert (
        assets.authorized_asset(user.pk, uuid.UUID(gone["id"]), allow_trashed=True).trashed is True
    )
    for target in (foreign["id"], str(uuid.uuid4())):
        with pytest.raises(AppError) as hidden:
            assets.authorized_asset(user.pk, uuid.UUID(target), allow_trashed=True)
        assert hidden.value.code == "NOT_FOUND"
    listed = assets.list_assets(
        user.pk, ids(mine["id"], gone["id"], foreign["id"], str(uuid.uuid4()))
    )
    assert [v.id for v in listed] == ids(mine["id"], gone["id"])  # unknown and foreign ids drop
    assert assets.list_assets(user.pk, []) == []


def test_a06_interface_read_asset_bytes(user: Any, other_user: Any, api: Api) -> None:
    asset = put_asset(api, "a.png", png(5, 5))
    assert assets.read_asset_bytes(user.pk, uuid.UUID(asset["id"]), max_bytes=10_000) == png(5, 5)
    with pytest.raises(AppError) as too_big:
        assets.read_asset_bytes(user.pk, uuid.UUID(asset["id"]), max_bytes=10)
    assert too_big.value.code == "A06_FILE_TOO_LARGE"
    with pytest.raises(AppError) as foreign:
        assets.read_asset_bytes(other_user.pk, uuid.UUID(asset["id"]), max_bytes=10_000)
    assert foreign.value.code == "NOT_FOUND"


def test_a06_interface_post_references(user: Any, other_user: Any, api: Api) -> None:
    first = api.post(
        f"{API}/references", {"type": "URL", "title": "A", "url": "https://a.example/"}
    ).json()
    second = api.post(
        f"{API}/references", {"type": "URL", "title": "B", "url": "https://b.example/"}
    ).json()
    post = create_post(api, "글")
    for ref in (first, second):
        api.post(f"{API}/posts/{post['id']}/references", {"reference_id": ref["id"]})
    views = assets.post_references(user.pk, uuid.UUID(post["id"]))
    assert [v.title for v in views] == ["B", "A"] and all(v.linked_at for v in views)
    assert views[0].to_dict()["post_count"] == 1
    assert assets.post_references(other_user.pk, uuid.UUID(post["id"])) == []


def test_a06_sink_is_the_registered_usage_sink(user: Any) -> None:
    from apps.assets.usage import SINK

    assert registry.asset_sink() is SINK


def test_a06_rebuild_asset_usage_recomputes_from_post_bodies(
    user: Any, other_user: Any, api: Api, other_api: Api
) -> None:
    """15.5: the command refills usage rows from the bodies (after deployment/Drive rebuild)."""
    asset = put_asset(api, "a.png", png())
    stale = put_asset(api, "b.png", png(3, 3))
    post = create_post(api, "글")
    save(api, post, with_asset_nodes(asset["id"]))
    foreign_asset = put_asset(other_api, "f.png", png(6, 6))
    foreign_post = create_post(other_api, "남의 글")
    save(other_api, foreign_post, with_asset_nodes(foreign_asset["id"]))
    AssetUsage.objects.all().delete()  # a database from before A06
    AssetUsage.objects.create(
        asset_id=stale["id"], post_id=post["id"], first_revision=1, last_revision=1, current=True
    )
    out = io.StringIO()
    call_command("rebuild_asset_usage", "--email", user.email, stdout=out)
    assert "1 post(s)" in out.getvalue()
    rows = {(str(u.asset_id), str(u.post_id)): u.current for u in AssetUsage.objects.all()}
    assert rows == {(asset["id"], post["id"]): True, (stale["id"], post["id"]): False}
    call_command("rebuild_asset_usage", stdout=io.StringIO())
    assert Asset.objects.get(pk=foreign_asset["id"]).usages.filter(current=True).count() == 1
    with pytest.raises(CommandError):
        call_command("rebuild_asset_usage", "--email", "nobody@example.com", stdout=io.StringIO())

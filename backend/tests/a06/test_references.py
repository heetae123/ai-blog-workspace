"""A06-R01 (three reference types, no server-side requests) and A06-R02 (library, links,
duplicates, delete limits)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.assets.models import PostReference, Reference
from tests.a03.helpers import Api, create_post, doc_of, save
from tests.a06.helpers import API, get_asset, pdf, png, put_asset, with_asset_nodes
from tests.helpers import assert_error_body, assert_matches

DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz_-0123"


def create(api: Api, **body: Any) -> Any:
    return api.post(f"{API}/references", body)


def make(api: Api, **body: Any) -> dict[str, Any]:
    resp = create(api, **body)
    return dict(assert_matches(resp, "Reference.json", 201))


def url_ref(
    api: Api, url: str = "https://Example.COM/Guide", title: str = "가이드", **kw: Any
) -> dict[str, Any]:
    return make(api, type="URL", title=title, url=url, **kw)


@pytest.fixture
def no_external(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Any Drive adapter lookup or outgoing HTTP call during a test is a failure."""
    calls: list[str] = []

    def fail(name: str) -> Any:
        def inner(*args: Any, **kwargs: Any) -> Any:
            calls.append(name)
            raise AssertionError(f"unexpected external call: {name}")

        return inner

    monkeypatch.setattr("apps.drive.adapters.get_adapter", fail("get_adapter"))
    monkeypatch.setattr("apps.drive.assets.get_adapter", fail("assets.get_adapter"))
    monkeypatch.setattr("urllib.request.urlopen", fail("urlopen"))
    monkeypatch.setattr("http.client.HTTPConnection.connect", fail("http.connect"))
    return calls


def test_a06_r01_three_reference_types(connected: Api, no_external: list[str]) -> None:
    """15.6: FILE, URL and DRIVE_FILE are registered; the server never contacts the URL or Drive
    (zero adapter calls); unrelated target fields come back null."""
    asset = put_asset(connected, "a.pdf", pdf())
    file_ref = make(
        connected,
        type="FILE",
        title="논문",
        asset_id=asset["id"],
        source="학회",
        author="김",
        note="메모",
    )
    assert (file_ref["asset_id"], file_ref["url"], file_ref["drive_file_id"]) == (
        asset["id"],
        None,
        None,
    )
    assert (file_ref["source"], file_ref["author"], file_ref["note"]) == ("학회", "김", "메모")
    url = url_ref(connected, "HTTPS://Docs.Example.COM:8443/Path/Case?Q=A#Frag")
    assert (
        url["url"] == "https://docs.example.com:8443/Path/Case?Q=A#Frag"
    )  # scheme+host lower-cased only
    assert (url["asset_id"], url["drive_file_id"]) == (None, None)
    drive = make(connected, type="DRIVE_FILE", title="드라이브 문서", drive_file_id=DRIVE_ID)
    assert drive["url"] == f"https://drive.google.com/open?id={DRIVE_ID}"
    assert drive["drive_file_id"] == DRIVE_ID and drive["asset_id"] is None
    assert url["source"] == "" and url["author"] == "" and url["note"] == ""
    assert all(r["post_count"] == 0 for r in (file_ref, url, drive))
    assert get_asset(connected, asset["id"])["reference_count"] == 1
    assert no_external == []


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "ftp://example.com/a",
        "file:///etc/passwd",
        "//example.com/a",
        "example.com/a",
        "https://user:pass@example.com/",
        "https://user@example.com/",
        "https://",
        "https:///path",
        "https://exa mple.com/",
        "https://example.com/a b",
        "https://example.com/\x07",
        "https://example.com/a\nb",
        "https://example.com:99999x/",
        "https://exa[mple.com/",
        "x" * 2001,
        "   ",
        "",
    ],
)
def test_a06_r01_bad_urls_are_422_with_a_field_error(
    api: Api, url: str, no_external: list[str]
) -> None:
    err = assert_error_body(create(api, type="URL", title="x", url=url), "VALIDATION_FAILED", 422)
    assert "url" in err["details"]["fields"]
    assert Reference.objects.count() == 0 and no_external == []


def test_a06_r01_url_boundary_cases_are_accepted(api: Api) -> None:
    assert (
        url_ref(api, "  http://localhost:3000/a?b=c  ", "로컬")["url"]
        == "http://localhost:3000/a?b=c"
    )
    assert url_ref(api, "https://[::1]/x", "v6")["url"] == "https://[::1]/x"
    assert url_ref(api, "https://example.org", "루트")["url"] == "https://example.org"
    exact = "https://example.net/" + "a" * (2000 - len("https://example.net/"))
    assert url_ref(api, exact, "긴 주소")["url"] == exact


def test_a06_r01_write_shape_is_enforced(api: Api) -> None:
    """ReferenceWrite: the one target field matching `type`, nothing else, known fields only."""
    asset = put_asset(api, "a.png", png())
    bad_bodies: list[dict[str, Any]] = [
        {"type": "URL", "title": "x"},
        {"type": "FILE", "title": "x"},
        {"type": "DRIVE_FILE", "title": "x"},
        {"type": "URL", "title": "x", "url": "https://a.example/", "asset_id": asset["id"]},
        {"type": "FILE", "title": "x", "asset_id": asset["id"], "url": "https://a.example/"},
        {
            "type": "DRIVE_FILE",
            "title": "x",
            "drive_file_id": DRIVE_ID,
            "url": "https://a.example/",
        },
        {"type": "DRIVE_FILE", "title": "x", "drive_file_id": "short"},
        {"type": "DRIVE_FILE", "title": "x", "drive_file_id": "has space 1234567890"},
        {"type": "PDF", "title": "x", "url": "https://a.example/"},
        {"title": "x", "url": "https://a.example/"},
        {"type": "URL", "url": "https://a.example/"},
        {"type": "URL", "title": "", "url": "https://a.example/"},
        {"type": "URL", "title": "x" * 301, "url": "https://a.example/"},
        {"type": "URL", "title": "x", "url": "https://a.example/", "note": "n" * 2001},
        {"type": "URL", "title": "x", "url": "https://a.example/", "source": "s" * 301},
        {"type": "URL", "title": "x", "url": "https://a.example/", "author": "a" * 201},
        {"type": "URL", "title": "x", "url": "https://a.example/", "owner": "me"},
        {"type": "URL", "title": "x", "url": "https://a.example/", "note": None},
    ]
    for body in bad_bodies:
        assert_error_body(create(api, **body), "VALIDATION_FAILED", 422)
    assert Reference.objects.count() == 0
    assert_error_body(
        api.post(
            f"{API}/references",
            {"type": "URL", "title": "x", "url": "https://a.example/"},
            csrf=False,
        ),
        "CSRF_FAILED",
        403,
    )
    assert_error_body(Api().post(f"{API}/references", {}, csrf=False), "AUTH_REQUIRED", 401)


def test_a06_r01_file_reference_needs_a_usable_own_asset(api: Api, other_api: Api) -> None:
    """15.6: FILE needs an own asset outside the trash: foreign/missing 404, trashed 422."""
    foreign = put_asset(other_api, "f.png", png(5, 5))
    own = put_asset(api, "o.png", png())
    assert_error_body(create(api, type="FILE", title="x", asset_id=foreign["id"]), "NOT_FOUND", 404)
    assert_error_body(
        create(api, type="FILE", title="x", asset_id=str(uuid.uuid4())), "NOT_FOUND", 404
    )
    api.delete(f"{API}/assets/{own['id']}")
    err = assert_error_body(
        create(api, type="FILE", title="x", asset_id=own["id"]), "A06_ASSET_NOT_USABLE", 422
    )
    assert err["details"]["reasons"] == ["TRASHED"]


def test_a06_r02_duplicates_are_409_with_the_existing_id(api: Api, other_api: Api) -> None:
    """15.6: the same target (url_norm, asset, drive id) twice for one owner is
    A06_REFERENCE_DUPLICATE; another owner may register it."""
    first = url_ref(api, "https://Example.com/Guide/")
    for variant in ("https://example.com/Guide/", "HTTPS://EXAMPLE.COM/Guide/#section"):
        err = assert_error_body(
            create(api, type="URL", title="또", url=variant), "A06_REFERENCE_DUPLICATE", 409
        )
        assert err["details"]["existing_id"] == first["id"]
    assert url_ref(api, "https://example.com/guide/", "경로는 대소문자 구분")["id"] != first["id"]
    assert url_ref(api, "https://example.com/", "루트 슬래시")["id"]
    assert_error_body(
        create(api, type="URL", title="x", url="https://example.com"),
        "A06_REFERENCE_DUPLICATE",
        409,
    )
    asset = put_asset(api, "a.png", png())
    file_ref = make(api, type="FILE", title="f", asset_id=asset["id"])
    err = assert_error_body(
        create(api, type="FILE", title="g", asset_id=asset["id"]), "A06_REFERENCE_DUPLICATE", 409
    )
    assert err["details"]["existing_id"] == file_ref["id"]
    drive_ref = make(api, type="DRIVE_FILE", title="d", drive_file_id=DRIVE_ID)
    err = assert_error_body(
        create(api, type="DRIVE_FILE", title="e", drive_file_id=DRIVE_ID),
        "A06_REFERENCE_DUPLICATE",
        409,
    )
    assert err["details"]["existing_id"] == drive_ref["id"]
    assert (
        make(other_api, type="URL", title="같은 주소", url="https://example.com/Guide/")["id"]
        != first["id"]
    )
    assert make(other_api, type="DRIVE_FILE", title="같은 파일", drive_file_id=DRIVE_ID)["id"]


def test_a06_r02_owner_reference_limit(api: Api, settings: Any) -> None:
    settings.AIBW_REFERENCE_MAX_COUNT = 2
    url_ref(api, "https://a.example/1")
    url_ref(api, "https://a.example/2")
    err = assert_error_body(
        create(api, type="URL", title="x", url="https://a.example/3"), "A06_LIMIT_EXCEEDED", 422
    )
    assert err["details"]["limit"] == 2


def test_a06_r02_library_get_patch_and_other_users(api: Api, other_api: Api) -> None:
    ref = url_ref(api, "https://a.example/x", "처음")
    got = assert_matches(api.get(f"{API}/references/{ref['id']}"), "Reference.json")
    assert got == ref
    patched = assert_matches(
        api.patch(
            f"{API}/references/{ref['id']}",
            {"title": "바뀜", "note": "새 메모", "url": "HTTP://B.Example/y"},
        ),
        "Reference.json",
    )
    assert (patched["title"], patched["note"], patched["url"]) == (
        "바뀜",
        "새 메모",
        "http://b.example/y",
    )
    assert patched["updated_at"] >= ref["updated_at"] and patched["created_at"] == ref["created_at"]
    cleared = assert_matches(
        api.patch(f"{API}/references/{ref['id']}", {"note": ""}), "Reference.json"
    )
    assert cleared["note"] == ""
    other = url_ref(api, "https://a.example/other", "다른")
    err = assert_error_body(
        api.patch(f"{API}/references/{other['id']}", {"url": "HTTP://B.example/y"}),
        "A06_REFERENCE_DUPLICATE",
        409,
    )
    assert err["details"]["existing_id"] == ref["id"]
    assert_error_body(
        api.patch(f"{API}/references/{ref['id']}", {"url": "ftp://x"}), "VALIDATION_FAILED", 422
    )
    for bad in (
        {},
        {"type": "FILE"},
        {"asset_id": str(uuid.uuid4())},
        {"drive_file_id": DRIVE_ID},
        {"title": ""},
        {"note": "n" * 2001},
    ):
        assert_error_body(api.patch(f"{API}/references/{ref['id']}", bad), "VALIDATION_FAILED", 422)
    drive = make(api, type="DRIVE_FILE", title="d", drive_file_id=DRIVE_ID)
    assert_error_body(
        api.patch(f"{API}/references/{drive['id']}", {"url": "https://a.example/z"}),
        "VALIDATION_FAILED",
        422,
    )
    assert (
        assert_matches(
            api.patch(f"{API}/references/{drive['id']}", {"title": "새 제목"}), "Reference.json"
        )["url"]
        == drive["url"]
    )
    # another user sees nothing and can change nothing
    assert_error_body(other_api.get(f"{API}/references/{ref['id']}"), "NOT_FOUND", 404)
    assert_error_body(
        other_api.patch(f"{API}/references/{ref['id']}", {"title": "x"}), "NOT_FOUND", 404
    )
    assert_error_body(other_api.delete(f"{API}/references/{ref['id']}"), "NOT_FOUND", 404)
    assert assert_matches(other_api.get(f"{API}/references"), "ReferencePage.json")["items"] == []
    assert_error_body(api.get(f"{API}/references/{uuid.uuid4()}"), "NOT_FOUND", 404)


def test_a06_r02_many_to_many_links_and_delete_rules(api: Api) -> None:
    """15.6: a reference links to many posts and a post to many references; deleting a linked
    reference is 409 A06_REFERENCE_IN_USE; after unlinking it works. Links never change the post
    revision."""
    ref_a = url_ref(api, "https://a.example/", "A")
    ref_b = url_ref(api, "https://b.example/", "B")
    post1, post2 = create_post(api, "하나"), create_post(api, "둘")
    save(api, post1, doc_of("본문"))
    before = api.get(f"{API}/posts/{post1['id']}").json()
    for post, ref in ((post1, ref_a), (post1, ref_b), (post2, ref_a)):
        assert (
            api.post(
                f"{API}/posts/{post['id']}/references", {"reference_id": ref["id"]}
            ).status_code
            == 204
        )
    assert (
        api.post(f"{API}/posts/{post1['id']}/references", {"reference_id": ref_a["id"]}).status_code
        == 204
    )
    assert PostReference.objects.count() == 3  # re-linking is not an error and adds nothing
    after = api.get(f"{API}/posts/{post1['id']}").json()
    assert (after["revision"], after["updated_at"]) == (before["revision"], before["updated_at"])
    assert (
        assert_matches(api.get(f"{API}/references/{ref_a['id']}"), "Reference.json")["post_count"]
        == 2
    )
    err = assert_error_body(
        api.delete(f"{API}/references/{ref_a['id']}"), "A06_REFERENCE_IN_USE", 409
    )
    assert err["details"]["post_count"] == 2
    listing = assert_matches(api.get(f"{API}/posts/{post1['id']}/references"), "ReferencePage.json")
    assert [r["id"] for r in listing["items"]] == [
        ref_b["id"],
        ref_a["id"],
    ]  # most recently linked first
    assert all("linked_at" in r for r in listing["items"])
    assert listing["items"][1]["post_count"] == 2
    assert api.delete(f"{API}/posts/{post1['id']}/references/{ref_a['id']}").status_code == 204
    assert (
        api.delete(f"{API}/posts/{post1['id']}/references/{ref_a['id']}").status_code == 204
    )  # also when absent
    assert_error_body(api.delete(f"{API}/references/{ref_a['id']}"), "A06_REFERENCE_IN_USE", 409)
    api.delete(f"{API}/posts/{post2['id']}/references/{ref_a['id']}")
    assert api.delete(f"{API}/references/{ref_a['id']}").status_code == 204
    assert_error_body(api.get(f"{API}/references/{ref_a['id']}"), "NOT_FOUND", 404)
    assert api.get(f"{API}/posts/{post1['id']}").json()["revision"] == before["revision"]
    in_library = assert_matches(api.get(f"{API}/references"), "ReferencePage.json")["items"]
    assert {r["id"] for r in in_library} == {ref_b["id"]}


def test_a06_r02_link_rules(api: Api, other_api: Api, settings: Any) -> None:
    """15.6: the post must be the caller's (404) and not trashed (409 A03_POST_TRASHED); the
    reference must be the caller's; at most N links per post (422); references in the body are
    unrelated to links."""
    ref = url_ref(api, "https://a.example/", "A")
    foreign_ref = url_ref(other_api, "https://f.example/", "F")
    post = create_post(api, "글")
    foreign_post = create_post(other_api, "남의 글")
    link = f"{API}/posts/{post['id']}/references"
    assert_error_body(api.post(link, {"reference_id": foreign_ref["id"]}), "NOT_FOUND", 404)
    assert_error_body(api.post(link, {"reference_id": str(uuid.uuid4())}), "NOT_FOUND", 404)
    assert_error_body(
        api.post(f"{API}/posts/{foreign_post['id']}/references", {"reference_id": ref["id"]}),
        "NOT_FOUND",
        404,
    )
    assert_error_body(api.get(f"{API}/posts/{foreign_post['id']}/references"), "NOT_FOUND", 404)
    assert_error_body(
        api.delete(f"{API}/posts/{foreign_post['id']}/references/{ref['id']}"), "NOT_FOUND", 404
    )
    for bad in ({}, {"reference_id": "nope"}, {"reference_id": ref["id"], "x": 1}):
        assert_error_body(api.post(link, bad), "VALIDATION_FAILED", 422)
    assert_error_body(api.post(link, {"reference_id": ref["id"]}, csrf=False), "CSRF_FAILED", 403)
    assert_error_body(api.delete(f"{link}/{ref['id']}", csrf=False), "CSRF_FAILED", 403)
    assert_error_body(Api().get(link), "AUTH_REQUIRED", 401)
    assert api.post(link, {"reference_id": ref["id"]}).status_code == 204
    settings.AIBW_POST_REFERENCE_MAX = 1
    second = url_ref(api, "https://b.example/", "B")
    err = assert_error_body(
        api.post(link, {"reference_id": second["id"]}), "A06_LIMIT_EXCEEDED", 422
    )
    assert err["details"]["limit"] == 1
    assert (
        api.post(link, {"reference_id": ref["id"]}).status_code == 204
    )  # already linked: no error
    api.delete(f"{API}/posts/{post['id']}")  # trash the post
    assert_error_body(api.post(link, {"reference_id": second["id"]}), "A03_POST_TRASHED", 409)
    assert (
        assert_matches(api.get(link), "ReferencePage.json")["items"][0]["id"] == ref["id"]
    )  # still readable
    assert api.delete(f"{link}/{ref['id']}").status_code == 204  # and unlinkable


def test_a06_r02_reference_to_asset_blocks_asset_trashing_until_deleted(api: Api) -> None:
    """15.6: FILE references block trashing the asset; deleting the reference leaves the asset."""
    asset = put_asset(api, "a.pdf", pdf())
    ref = make(api, type="FILE", title="논문", asset_id=asset["id"])
    err = assert_error_body(api.delete(f"{API}/assets/{asset['id']}"), "A06_ASSET_IN_USE", 409)
    assert err["details"]["reference_ids"] == [ref["id"]] and err["details"]["post_count"] == 0
    report = assert_matches(api.get(f"{API}/assets/{asset['id']}/usage"), "AssetUsage.json")
    assert (
        report["references"] == [{"reference_id": ref["id"], "title": "논문"}]
        and report["trashable"] is False
    )
    assert api.delete(f"{API}/references/{ref['id']}").status_code == 204
    assert get_asset(api, asset["id"])["reference_count"] == 0  # the asset itself is untouched
    assert api.delete(f"{API}/assets/{asset['id']}").status_code == 204


def test_a06_r02_body_assets_and_reference_links_are_separate(api: Api) -> None:
    """15.5: linking a reference does not use an asset in the body, and the body's asset is not a
    reference."""
    asset = put_asset(api, "a.png", png())
    ref = make(api, type="FILE", title="f", asset_id=asset["id"])
    post = create_post(api, "글")
    save(api, post, with_asset_nodes(asset["id"]))
    api.post(f"{API}/posts/{post['id']}/references", {"reference_id": ref["id"]})
    refs = assert_matches(api.get(f"{API}/posts/{post['id']}/references"), "ReferencePage.json")[
        "items"
    ]
    assert [r["id"] for r in refs] == [ref["id"]]
    assert (
        get_asset(api, asset["id"])["usage_count"] == 1
        and get_asset(api, asset["id"])["reference_count"] == 1
    )


def test_a06_r02_reference_list_search_and_paging(api: Api) -> None:
    refs = [
        url_ref(
            api,
            f"https://site{i}.example/",
            f"자료 {i}",
            source="블로그" if i % 2 else "책",
            author=f"저자{i}",
        )
        for i in range(5)
    ]
    drive = make(api, type="DRIVE_FILE", title="드라이브", drive_file_id=DRIVE_ID, note="중요 노트")
    page = assert_matches(api.get(f"{API}/references", limit=4), "ReferencePage.json")
    assert [r["id"] for r in page["items"]] == [drive["id"], *[r["id"] for r in reversed(refs)][:3]]
    rest = assert_matches(
        api.get(f"{API}/references", limit=4, cursor=page["next_cursor"]), "ReferencePage.json"
    )
    assert [r["id"] for r in rest["items"]] == [refs[1]["id"], refs[0]["id"]] and rest[
        "next_cursor"
    ] is None
    assert_error_body(
        api.get(f"{API}/references", limit=4, cursor=page["next_cursor"], q="x"),
        "VALIDATION_FAILED",
        422,
    )
    assert_error_body(api.get(f"{API}/references", cursor="@@"), "VALIDATION_FAILED", 422)

    def ids(**params: Any) -> list[str]:
        return [
            r["id"]
            for r in assert_matches(api.get(f"{API}/references", **params), "ReferencePage.json")[
                "items"
            ]
        ]

    assert ids(type="DRIVE_FILE") == [drive["id"]]
    assert set(ids(type="URL")) == {r["id"] for r in refs}
    assert ids(q="저자3") == [refs[3]["id"]]
    assert ids(q="중요") == [drive["id"]]
    assert set(ids(q="블로그")) == {refs[1]["id"], refs[3]["id"]}
    assert ids(q="SITE2.EXAMPLE") == [refs[2]["id"]]
    assert ids(q="자료 저자4") == [refs[4]["id"]]
    assert ids(q="%") == []
    for bad in ({"limit": 0}, {"limit": 101}, {"type": "PDF"}, {"q": ""}, {"q": "x" * 101}):
        assert_error_body(api.get(f"{API}/references", **bad), "VALIDATION_FAILED", 422)
    link_post = create_post(api, "글")
    for r in refs[:3]:
        api.post(f"{API}/posts/{link_post['id']}/references", {"reference_id": r["id"]})
    first = assert_matches(
        api.get(f"{API}/posts/{link_post['id']}/references", limit=2), "ReferencePage.json"
    )
    second = assert_matches(
        api.get(f"{API}/posts/{link_post['id']}/references", limit=2, cursor=first["next_cursor"]),
        "ReferencePage.json",
    )
    assert [r["id"] for r in first["items"] + second["items"]] == [
        refs[2]["id"],
        refs[1]["id"],
        refs[0]["id"],
    ]
    assert second["next_cursor"] is None
    assert_error_body(
        api.get(f"{API}/posts/{link_post['id']}/references", cursor=first["next_cursor"][::-1]),
        "VALIDATION_FAILED",
        422,
    )

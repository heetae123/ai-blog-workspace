"""A03-R02: list filters, sort, cursor and substring search with match display."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.posts import interfaces
from tests.a03.fake_drive import FakeDrive, sync_like_a05
from tests.a03.helpers import Api, body_of, create_post, doc_of, document, key, paragraph, save
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"


def titles(resp: Any) -> list[str]:
    return [p["title"] for p in assert_matches(resp, "PostPage.json")["items"]]


def make(api: Api, title: str, body: str | None = None, **extra: Any) -> dict[str, Any]:
    post = create_post(api, title, **extra)
    if body is not None:
        save(api, post, doc_of(body))
    return post


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("검", ["검색 엔진 설계"]),  # one character
        ("검색", ["검색 엔진 설계"]),  # two characters
        ("엔진 설", ["검색 엔진 설계"]),  # whitespace splits terms (both must match)
        ("진 설", ["검색 엔진 설계"]),  # each word matches on its own, in any order
        ("색엔", []),  # but a word cannot skip the space that is in the text
        ("설계", ["검색 엔진 설계"]),
        ("rest", ["REST API 가이드"]),  # case-insensitive
        ("API 가이", ["REST API 가이드"]),  # Korean/English mix, mid-word
        ("ＡＰＩ", ["REST API 가이드"]),  # full-width folds to ASCII (NFKC)
        ("가이드", ["REST API 가이드"]),
        ("100%", ["성공률 100%"]),  # LIKE wildcards are literal
        ("100_", []),
        ("%", ["성공률 100%"]),
        ("_", ["snake_case 이름"]),
        ("없는단어", []),
    ],
)
def test_substring_search_cases(api: Api, query: str, expected: list[str]) -> None:
    """A03-R02: one/two/many characters, mid-word, mixed script, case, NFKC and LIKE escaping."""
    for title in (
        "검색 엔진 설계",
        "REST API 가이드",
        "성공률 100%",
        "snake_case 이름",
        "성공률 1000",
    ):
        make(api, title)
    assert sorted(titles(api.get(POSTS, q=query))) == sorted(expected)


def test_search_scopes_title_tag_category_body(api: Api) -> None:
    """A03-R02: each term may match title, tag, category (incl. parent) or body; all terms
    must hit."""
    root = body_of(api.post("/api/v1/categories", {"name": "여행"}))
    child = body_of(api.post("/api/v1/categories", {"name": "일본", "parent_id": root["id"]}))
    tag = body_of(api.post("/api/v1/tags", {"name": "맛집"}))
    post = make(api, "도쿄 기록", "라멘이 맛있었다", category_id=child["id"], tag_ids=[tag["id"]])
    make(api, "다른 글", "본문 없음")

    def hit(q: str) -> list[str]:
        return titles(api.get(POSTS, q=q))

    assert hit("도쿄") == ["도쿄 기록"]  # title
    assert hit("맛집") == ["도쿄 기록"]  # tag
    assert hit("일본") == ["도쿄 기록"]  # category
    assert hit("여행") == ["도쿄 기록"]  # parent category
    assert hit("라멘") == ["도쿄 기록"]  # body
    assert hit("도쿄 맛집 여행 라멘") == ["도쿄 기록"]  # every term, each in another place
    assert hit("도쿄 없는말") == []  # one missing term fails the post
    items = body_of(api.get(POSTS, q="도쿄 맛집 여행 라멘"))["items"]
    assert items[0]["id"] == post["id"]
    assert items[0]["match"]["fields"] == ["TITLE", "TAG", "CATEGORY", "BODY"]


def test_match_display_data(api: Api) -> None:
    """A03-R02: match gives title segments and a body snippet of plain text with hit marks."""
    long_body = "앞 문장입니다. " * 40 + "찾는단어가 여기 있다 " + "뒷 문장입니다. " * 40
    make(api, "Python 검색 노트", long_body)
    page = assert_matches(api.get(POSTS, q="python 찾는단어"), "PostPage.json")
    match = page["items"][0]["match"]
    assert match["fields"] == ["TITLE", "BODY"]
    assert match["title"] == [
        {"text": "Python", "hit": True},
        {"text": " 검색 노트", "hit": False},
    ]
    snippet = match["snippet"]
    assert sum(len(s["text"]) for s in snippet) <= 160 and len(snippet) <= 40
    assert any(s["hit"] and s["text"] == "찾는단어" for s in snippet)
    assert all(s["text"] for s in snippet)
    # without q there is no match key at all
    assert "match" not in body_of(api.get(POSTS))["items"][0]


def test_search_text_is_plain_and_never_html(api: Api) -> None:
    """A03-R02: markup in a body is returned as plain text segments (the client escapes)."""
    make(api, "XSS 시험", "<script>alert(1)</script> 위험")
    match = body_of(api.get(POSTS, q="script"))["items"][0]["match"]
    joined = "".join(s["text"] for s in match["snippet"])
    assert "<script>alert(1)</script>" in joined
    assert all(set(s) == {"text", "hit"} for s in match["snippet"])


def test_search_covers_code_math_image_alt_and_attachment(api: Api) -> None:
    """A03-R02: body_text includes code blocks, math, mermaid, image alt and attachment names."""
    asset = str(uuid.uuid4())
    post = create_post(api, "여러 노드")
    doc = document(
        {
            "type": "codeBlock",
            "attrs": {"language": "python"},
            "content": [{"type": "text", "text": "def zebra():"}],
        },
        {"type": "mathBlock", "attrs": {"latex": "\\alpha_{quokka}"}},
        {"type": "mermaid", "attrs": {"code": "graph TD; narwhal-->B"}},
        {
            "type": "image",
            "attrs": {"asset_id": asset, "src": None, "alt": "pangolin photo", "title": None},
        },
        {
            "type": "attachment",
            "attrs": {"asset_id": str(uuid.uuid4()), "name": "ocelot-report.pdf"},
        },
        asset_ids=(asset,),
    )
    doc["asset_ids"] = sorted({asset, doc["doc"]["content"][4]["attrs"]["asset_id"]})
    save(api, post, doc)
    for word in ("zebra", "quokka", "narwhal", "pangolin", "ocelot"):
        assert titles(api.get(POSTS, q=word)) == ["여러 노드"], word


def test_trash_archive_and_other_users_are_excluded(api: Api, other_api: Api) -> None:
    """A03-R02: trash is excluded from search; archived posts are found by q but not
    listed by default."""
    keep = make(api, "공개 토끼", "내용")
    gone = make(api, "버린 토끼", "내용")
    old = make(api, "보관 토끼", "내용")
    make(other_api, "남의 토끼", "내용")
    api.delete(f"{POSTS}/{gone['id']}")
    api.patch(f"{POSTS}/{old['id']}", {"archived": True})
    assert sorted(titles(api.get(POSTS, q="토끼"))) == ["공개 토끼", "보관 토끼"]
    assert titles(api.get(POSTS)) == ["공개 토끼"]  # archived hidden without q
    assert titles(api.get(POSTS, archived="true")) == ["보관 토끼"]
    assert titles(api.get(POSTS, q="토끼", archived="false")) == ["공개 토끼"]
    assert titles(api.get(POSTS, q="토끼", trashed="true")) == ["버린 토끼"]
    assert [p.title for p in interfaces.search_posts(uuid.UUID(int=0), "토끼")] == []
    assert keep["id"]


def test_body_search_survives_sync_cleanup(api: Api, user: Any) -> None:
    """A03-R02: after Drive sync deleted the snapshots, the body is still searchable."""
    drive = FakeDrive()
    post = make(api, "동기화 글", "수달이 헤엄친다")
    sync_like_a05(user.pk, uuid.UUID(post["id"]), drive)
    from apps.posts.models import PostSnapshot

    assert not PostSnapshot.objects.filter(post_id=post["id"]).exists()
    assert titles(api.get(POSTS, q="수달")) == ["동기화 글"]
    save(api, {**post, "revision": 1}, doc_of("고슴도치가 달린다"))
    assert titles(api.get(POSTS, q="수달")) == []  # search text follows the new revision
    assert titles(api.get(POSTS, q="고슴도치")) == ["동기화 글"]


def test_query_validation_and_term_limit(api: Api) -> None:
    """A03-R02: q is 1-100 chars; extra words beyond five are ignored."""
    make(api, "a b c d e", "내용")
    assert_error_body(api.get(POSTS, q="   "), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(POSTS, q="x" * 101), "VALIDATION_FAILED", 422)
    assert titles(api.get(POSTS, q="x" * 100)) == []
    assert titles(api.get(POSTS, q="a b c d e zzz")) == ["a b c d e"]  # 6th word ignored
    assert titles(api.get(POSTS, q="a b c d zzz e")) == []  # 5th word is "zzz"
    assert_error_body(api.get(POSTS, sort="RELEVANCE"), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(POSTS, sort="NOPE"), "VALIDATION_FAILED", 422)


def test_relevance_weights_title_over_tag_over_category_over_body(api: Api) -> None:
    """A03-R02: score = title 8 + tag 4 + category 2 + body 1 per term; ties fall back to
    updated_at."""
    tag = body_of(api.post("/api/v1/tags", {"name": "사과"}))
    cat = body_of(api.post("/api/v1/categories", {"name": "사과"}))
    make(api, "본문만", "사과 이야기")
    make(api, "분류만", None, category_id=cat["id"])
    make(api, "태그만", None, tag_ids=[tag["id"]])
    make(api, "사과 제목", None)
    make(api, "전부 사과", "사과", category_id=cat["id"], tag_ids=[tag["id"]])
    assert titles(api.get(POSTS, q="사과")) == [
        "전부 사과",
        "사과 제목",
        "태그만",
        "분류만",
        "본문만",
    ]
    assert titles(api.get(POSTS, q="사과", sort="UPDATED_DESC"))[0] == "전부 사과"


def test_sorts_and_cursor_paging(api: Api) -> None:
    """A03-R02: sorts are stable; cursors continue without gaps or repeats for every sort."""
    names = ["다", "가", "라", "Ba", "나", "ab", "마"]
    for name in names:
        make(api, name, "공통")
    for sort in ("UPDATED_DESC", "CREATED_DESC", "TITLE_ASC"):
        seen: list[str] = []
        cursor = None
        while True:
            page = assert_matches(
                api.get(
                    POSTS, **({"sort": sort, "limit": 3} | ({"cursor": cursor} if cursor else {}))
                ),
                "PostPage.json",
            )
            seen += [p["title"] for p in page["items"]]
            cursor = page["next_cursor"]
            if not cursor:
                break
        assert len(seen) == len(set(seen)) == len(names), sort
        if sort == "TITLE_ASC":
            assert seen == sorted(names, key=str.lower)
        else:
            assert seen == list(reversed(names))
    # relevance paging
    seen = []
    cursor = None
    while True:
        params: dict[str, Any] = {"q": "공통", "limit": 2}
        if cursor:
            params["cursor"] = cursor
        page = body_of(api.get(POSTS, **params))
        seen += [p["title"] for p in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert len(seen) == len(set(seen)) == len(names)


def test_cursor_is_bound_to_filters_and_sort(api: Api) -> None:
    """A03-R02: a cursor used with other filters/sort/q is 422; garbage cursors are 422."""
    for i in range(4):
        make(api, f"글{i}", "본문")
    page = body_of(api.get(POSTS, limit=2))
    cursor = page["next_cursor"]
    assert_error_body(
        api.get(POSTS, limit=2, cursor=cursor, favorite="true"), "VALIDATION_FAILED", 422
    )
    assert_error_body(
        api.get(POSTS, limit=2, cursor=cursor, sort="TITLE_ASC"), "VALIDATION_FAILED", 422
    )
    assert_error_body(api.get(POSTS, limit=2, cursor=cursor, q="글"), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(POSTS, limit=2, cursor="@@@"), "VALIDATION_FAILED", 422)
    assert_error_body(api.get(POSTS, limit=101), "VALIDATION_FAILED", 422)
    assert len(body_of(api.get(POSTS, limit=2, cursor=cursor))["items"]) == 2


def test_filters_combine_with_and(api: Api) -> None:
    """A03-R02: favorite, editing_state, category (parent includes children), tag, trashed."""
    parent = body_of(api.post("/api/v1/categories", {"name": "부모"}))
    kid = body_of(api.post("/api/v1/categories", {"name": "자식", "parent_id": parent["id"]}))
    elsewhere = body_of(api.post("/api/v1/categories", {"name": "다른곳"}))
    tag = body_of(api.post("/api/v1/tags", {"name": "필터"}))
    make(api, "부모분류", category_id=parent["id"])
    make(api, "자식분류", category_id=kid["id"], tag_ids=[tag["id"]])
    fav = make(api, "다른분류", category_id=elsewhere["id"])
    api.patch(f"{POSTS}/{fav['id']}", {"favorite": True, "editing_state": "ACTIVE"})
    make(api, "분류없음")

    assert sorted(titles(api.get(POSTS, category_id=parent["id"]))) == ["부모분류", "자식분류"]
    assert titles(api.get(POSTS, category_id=kid["id"])) == ["자식분류"]
    assert titles(api.get(POSTS, tag_id=tag["id"])) == ["자식분류"]
    assert titles(api.get(POSTS, favorite="true")) == ["다른분류"]
    assert set(titles(api.get(POSTS, favorite="false"))) == {"분류없음", "부모분류", "자식분류"}
    assert titles(api.get(POSTS, editing_state="ACTIVE")) == ["다른분류"]
    assert titles(api.get(POSTS, editing_state="ACTIVE", favorite="false")) == []
    assert titles(api.get(POSTS, category_id=str(uuid.uuid4()))) == []
    assert_error_body(api.get(POSTS, editing_state="X"), "VALIDATION_FAILED", 422)


def test_search_posts_interface(api: Api, user: Any, other_user: Any) -> None:
    """A03-R02: apps.posts.interfaces.search_posts serves other modules the same way."""
    make(api, "인터페이스 검색", "본문")
    found = interfaces.search_posts(user.pk, "인터페이스")
    assert [p.title for p in found] == ["인터페이스 검색"] and found[0].owner_id == user.pk
    assert interfaces.search_posts(other_user.pk, "인터페이스") == []
    assert paragraph("x")  # keep helper import used
    assert key()

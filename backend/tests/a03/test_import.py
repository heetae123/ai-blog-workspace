"""A03-R06: single-file Markdown import via the A04 converter (AUD-05)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from apps.converter import interfaces as converter
from apps.posts import imports
from tests.a03.helpers import Api, body_of, create_post, fetch, key
from tests.helpers import assert_error_body, assert_matches

IMPORT = "/api/v1/imports/markdown"
PLAIN = "# 가져온 제목\n\n본문 문단입니다.\n\n- 항목 하나\n- 항목 둘\n"
WITH_WARNING = "# 경고 글\n\n![외부](https://example.com/a.png)\n\n<div>원시 HTML</div>\n"


def do_import(api: Api, markdown: str, **extra: Any) -> Any:
    payload = {"filename": "note.md", "markdown": markdown, "idempotency_key": key(), **extra}
    return api.post(IMPORT, payload)


def preview(api: Api, markdown: str) -> dict[str, Any]:
    resp = api.post(
        "/api/v1/convert", {"source": "MARKDOWN", "target": "JSON", "markdown": markdown}
    )
    assert resp.status_code == 200, resp.content
    return dict(body_of(resp))


def test_import_plain_markdown_creates_draft_revision_one(api: Api) -> None:
    """A03-R06: no warnings needing approval -> new DRAFT post at revision 1, title from the H1."""
    result = assert_matches(do_import(api, PLAIN), "ImportResult.json", 201)
    post = result["post"]
    assert post["title"] == "가져온 제목" and post["revision"] == 1
    assert post["editing_state"] == "DRAFT" and post["published_revision"] is None
    assert post["synced_revision"] is None
    assert result["converter_version"] == converter.converter_version()
    assert all(w["severity"] == "INFO" for w in result["warnings"])
    snap = assert_matches(api.get(f"/api/v1/posts/{post['id']}/document"), "DocumentSnapshot.json")
    assert snap["document"]["doc"]["content"][0]["type"] == "heading"  # H1 kept in the body
    assert snap["content_hash"] == post["content_hash"]
    assert post["content_hash"] == preview(api, PLAIN)["output_hash"]
    assert body_of(api.get("/api/v1/posts", q="항목 둘"))["items"][0]["id"] == post["id"]


@pytest.mark.parametrize(
    ("filename", "markdown", "title", "expected"),
    [
        ("my-notes.md", "그냥 본문", None, "my-notes"),
        ("dir\\보고서.markdown", "## 소제목만\n", None, "보고서"),
        ("x.md", "# 제목\n", "직접 지정", "직접 지정"),
        ("x.md", "# **굵은** 제목\n", None, "굵은 제목"),
    ],
)
def test_import_title_rules(
    api: Api, filename: str, markdown: str, title: str | None, expected: str
) -> None:
    """A03-R06: title = given, else first level-1 heading text, else file name without extension."""
    extra: dict[str, Any] = {"title": title} if title else {}
    resp = api.post(
        IMPORT,
        {"filename": filename, "markdown": markdown, "idempotency_key": key(), **extra},
    )
    assert assert_matches(resp, "ImportResult.json", 201)["post"]["title"] == expected


def test_warning_needs_approved_hash_from_preview(api: Api) -> None:
    """A03-R06: WARNING-level loss needs approved_source_hash == this conversion's source_hash."""
    shown = preview(api, WITH_WARNING)
    assert any(w["severity"] == "WARNING" for w in shown["warnings"])
    refusal = assert_error_body(do_import(api, WITH_WARNING), "A03_IMPORT_APPROVAL_REQUIRED", 409)
    assert refusal["details"]["source_hash"] == shown["source_hash"]
    assert {w["code"] for w in refusal["details"]["warnings"]} >= {
        "A04_EXTERNAL_IMAGE_LINKED",
        "A04_RAW_HTML_PRESERVED",
    }
    assert body_of(api.get("/api/v1/posts"))["items"] == []  # nothing was created
    wrong = do_import(api, WITH_WARNING, approved_source_hash="0" * 64)
    assert_error_body(wrong, "A03_IMPORT_APPROVAL_REQUIRED", 409)
    # an approval for another text (the file changed after the preview) is refused too
    other = preview(api, WITH_WARNING + "\n추가된 줄\n")["source_hash"]
    assert_error_body(
        do_import(api, WITH_WARNING, approved_source_hash=other),
        "A03_IMPORT_APPROVAL_REQUIRED",
        409,
    )
    ok = assert_matches(
        do_import(api, WITH_WARNING, approved_source_hash=shown["source_hash"]),
        "ImportResult.json",
        201,
    )
    assert ok["source_hash"] == shown["source_hash"]
    assert {w["code"] for w in ok["warnings"]} >= {"A04_EXTERNAL_IMAGE_LINKED"}
    stored = body_of(api.get(f"/api/v1/posts/{ok['post']['id']}/document"))["document"]
    kinds = [n["type"] for n in stored["doc"]["content"]]
    assert "image" in kinds and "unsupportedBlock" in kinds  # external image linked, HTML preserved
    assert (
        stored["doc"]["content"][kinds.index("image")]["attrs"]["src"]
        == "https://example.com/a.png"
    )


def test_front_matter_is_preserved_not_parsed(api: Api) -> None:
    """A03-R06: front matter is kept as an unsupportedBlock; it never becomes title/tags/slug."""
    md = "---\ntitle: 숨은 제목\ntags: [a]\n---\n\n본문\n"
    needs = assert_error_body(do_import(api, md), "A03_IMPORT_APPROVAL_REQUIRED", 409)
    assert any(w["code"] == "A04_FRONT_MATTER_PRESERVED" for w in needs["details"]["warnings"])
    result = body_of(
        do_import(api, md, approved_source_hash=needs["details"]["source_hash"], filename="fm.md")
    )
    assert result["post"]["title"] == "fm" and result["post"]["tag_ids"] == []


def test_blocking_warning_refuses_import(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """A03-R06: a BLOCKING conversion is 422 A03_IMPORT_BLOCKED and creates nothing."""
    blocking = {
        "code": "A04_ASSET_PATH_MISSING",
        "path": "L1",
        "message": "막힘",
        "severity": "BLOCKING",
    }
    fake = {
        "target": "JSON",
        "profile": "DEFAULT",
        "source_hash": "a" * 64,
        "warnings": [blocking],
        "blocked": True,
        "converter_version": converter.converter_version(),
    }
    monkeypatch.setattr(imports.converter, "markdown_to_document", lambda _md: fake)
    body = assert_error_body(
        do_import(api, "x", approved_source_hash="a" * 64), "A03_IMPORT_BLOCKED", 422
    )
    assert body["details"]["warnings"] == [blocking]
    assert body_of(api.get("/api/v1/posts"))["items"] == []


def test_size_limit_is_one_mebibyte_of_utf8(api: Api) -> None:
    """A03-R06: 1 MiB is accepted, 1 MiB + 1 byte is 413 A04_INPUT_TOO_LARGE; 1 MiB counts bytes."""
    exact = "a" * (1024 * 1024)
    assert do_import(api, exact).status_code == 201
    body = assert_error_body(do_import(api, exact + "a"), "A04_INPUT_TOO_LARGE", 413)
    assert body["details"]["limit"] == 1024 * 1024
    korean = "가" * (1024 * 1024 // 3 + 1)  # fewer characters than 1 MiB, more bytes
    assert_error_body(do_import(api, korean), "A04_INPUT_TOO_LARGE", 413)
    assert len(body_of(api.get("/api/v1/posts"))["items"]) == 1


def test_filename_and_field_validation(api: Api) -> None:
    """A03-R06: only .md/.markdown names; unknown fields, bad hash and bad ids are 422."""
    for name in ("note.txt", "note", "note.md.exe"):
        assert_error_body(
            api.post(IMPORT, {"filename": name, "markdown": "x", "idempotency_key": key()}),
            "VALIDATION_FAILED",
            422,
        )
    assert_error_body(do_import(api, "x", approved_source_hash="xyz"), "VALIDATION_FAILED", 422)
    assert_error_body(do_import(api, "x", extra=1), "VALIDATION_FAILED", 422)
    assert_error_body(do_import(api, "x", category_id=str(uuid.uuid4())), "VALIDATION_FAILED", 422)
    assert_error_body(do_import(api, "x", tag_ids=[str(uuid.uuid4())]), "VALIDATION_FAILED", 422)


def test_import_with_category_tags_and_ownership(api: Api, other_api: Api) -> None:
    """A03-R06: category/tags attach; another user's category is refused."""
    cat = body_of(api.post("/api/v1/categories", {"name": "가져온 글"}))
    tag = body_of(api.post("/api/v1/tags", {"name": "md"}))
    theirs = body_of(other_api.post("/api/v1/categories", {"name": "남의 분류"}))
    ok = assert_matches(
        do_import(api, PLAIN, category_id=cat["id"], tag_ids=[tag["id"]]), "ImportResult.json", 201
    )
    assert ok["post"]["category_id"] == cat["id"] and ok["post"]["tag_ids"] == [tag["id"]]
    assert_error_body(do_import(api, PLAIN, category_id=theirs["id"]), "VALIDATION_FAILED", 422)


def test_import_idempotency_and_no_input_retention(api: Api) -> None:
    """A03-R06: replay returns the same post; changed content with the same key is 409;
    input not stored."""
    k = key()
    payload = {"filename": "a.md", "markdown": PLAIN, "idempotency_key": k}
    first = assert_matches(api.post(IMPORT, payload), "ImportResult.json", 201)
    again = assert_matches(api.post(IMPORT, payload), "ImportResult.json", 201)
    assert first == again and len(body_of(api.get("/api/v1/posts"))["items"]) == 1
    assert_error_body(
        api.post(IMPORT, {**payload, "markdown": PLAIN + "\n추가"}), "DUPLICATE_REQUEST", 409
    )
    from apps.posts.models import IdempotencyRecord

    stored = IdempotencyRecord.objects.get(key=k)
    assert "본문 문단입니다" not in str(stored.response_body)  # the source text is not kept
    assert fetch(api, first["post"]["id"])["revision"] == 1


def test_import_never_publishes_or_syncs(api: Api) -> None:
    """A03-R06: imported posts start unsynced, unpublished and independent of any original file."""
    post = body_of(do_import(api, PLAIN))["post"]
    assert post["synced_revision"] is None and post["published_revision"] is None
    assert create_post(api, "비교용")["revision"] == 0

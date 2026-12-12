"""Markdown import of one file (13.8, AUD-05). The input is never stored or published."""

from __future__ import annotations

import copy
import hashlib
import uuid
from typing import Any

from django.utils import timezone

from apps.converter import interfaces as converter
from apps.posts import core, docs, idempotency, posts, registry, taxonomy
from apps.posts.docs import DocBundle
from apps.posts.dto import ImportResultData, MarkdownImportData
from apps.posts.textutil import heading_text, slugify
from shared.errors import AppError

MAX_MARKDOWN_BYTES = 1024 * 1024


def _too_large(actual: int) -> AppError:
    return AppError(
        "A04_INPUT_TOO_LARGE",
        413,
        "가져올 파일이 너무 큽니다. 1 MiB 이하의 파일을 선택해 주세요.",
        False,
        {"limit": MAX_MARKDOWN_BYTES, "actual": actual},
    )


def _stem(filename: str) -> str:
    name = filename.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    return name.rsplit(".", 1)[0] if "." in name else name


def run_import(owner_id: uuid.UUID, request: MarkdownImportData) -> tuple[int, dict[str, Any]]:
    size = len(request.markdown.encode("utf-8"))
    if size > MAX_MARKDOWN_BYTES:
        raise _too_large(size)
    payload = {
        "filename": request.filename,
        "markdown_sha256": hashlib.sha256(request.markdown.encode("utf-8")).hexdigest(),
        "category_id": str(request.category_id) if request.category_id else None,
        "approved_source_hash": request.approved_source_hash,
        "title": request.title,
        "tag_ids": sorted(str(t) for t in request.tag_ids),
    }

    def produce() -> tuple[int, Any]:
        taxonomy.resolve_refs(owner_id, request.category_id, request.tag_ids)
        result = converter.markdown_to_document(request.markdown)
        warnings = [dict(w) for w in result["warnings"]]
        if result["blocked"] or "document" not in result:
            raise AppError(
                "A03_IMPORT_BLOCKED",
                422,
                "가져올 수 없는 내용이 있어 변환을 막았습니다.",
                False,
                {"warnings": warnings},
            )
        approvable = [w for w in warnings if w["severity"] == "WARNING"]
        if approvable and request.approved_source_hash != result["source_hash"]:
            raise AppError(
                "A03_IMPORT_APPROVAL_REQUIRED",
                409,
                "변환 경고를 확인하고 승인해야 가져올 수 있습니다.",
                False,
                {"source_hash": result["source_hash"], "warnings": warnings},
            )
        bundle = DocBundle(
            copy.deepcopy(result["document"]),
            str(result["output_hash"]),
            str(result["converter_version"]),
        )
        title = posts.check_title(
            request.title or heading_text(bundle.document) or _stem(request.filename)
        )[:250]
        asset_ids = [uuid.UUID(a) for a in docs.asset_ids_of(bundle.document)]
        sink = registry.asset_sink()
        if sink is not None:
            sink.check_assets(
                owner_id,
                asset_ids,
                origin="IMPORT",
                node_kinds=docs.asset_node_kinds(bundle.document),
            )
        now = timezone.now()
        post = core.create_post_row(
            owner_id,
            title=title,
            slug=posts.unique_slug(owner_id, slugify(title)),
            category_id=request.category_id,
            revision=1,
            bundle=bundle,
            now=now,
        )
        core.finish_new_post(post, bundle, list(dict.fromkeys(request.tag_ids)))
        if sink is not None:
            sink.record_usage(owner_id, post.id, post.revision, asset_ids)
        body = ImportResultData(
            post=core.summary(post),
            source_hash=str(result["source_hash"]),
            converter_version=str(result["converter_version"]),
            warnings=tuple(warnings),
        )
        return 201, body.to_dict()

    status, body = idempotency.run(
        owner_id, request.idempotency_key, "import.markdown", payload, produce
    )
    return status, dict(body)


def import_markdown(owner_id: uuid.UUID, request: MarkdownImportData) -> ImportResultData:
    """Interface form: the post is loaded fresh, the conversion facts come from the first
    response."""
    _, body = run_import(owner_id, request)
    post = core.summary(core.owned_post(owner_id, uuid.UUID(body["post"]["id"])))
    return ImportResultData(
        post=post,
        source_hash=body["source_hash"],
        converter_version=body["converter_version"],
        warnings=tuple(body["warnings"]),
    )

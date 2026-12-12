"""Pure helpers: paths, front matter, ``preview_hash`` and commit text (17.3, 17.4, 17.6)."""

from __future__ import annotations

import base64
import hashlib
import json
import posixpath
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

from apps.publish.models import PublishDestination

SERVICE_VERSION = 1


def post_path(posts_dir: str, slug: str) -> str:
    name = f"{slug}.md"
    return f"{posts_dir}/{name}" if posts_dir else name


def asset_path(assets_dir: str, publish_name: str) -> str:
    return f"{assets_dir}/{publish_name}"


def relative_asset_path(posts_dir: str, assets_dir: str, publish_name: str) -> str:
    """Address of an asset inside the Markdown: relative to the post file (17.2, 17.3)."""
    full = asset_path(assets_dir, publish_name)
    base = posts_dir.strip("/")
    return posixpath.relpath(full, base) if base else full


def file_url(destination: PublishDestination, path: str) -> str:
    return (
        f"https://github.com/{destination.gh_owner}/{destination.repo}"
        f"/blob/{quote(destination.branch, safe='/')}/{quote(path, safe='/')}"
    )


def repo_url(destination: PublishDestination) -> str:
    return f"https://github.com/{destination.gh_owner}/{destination.repo}"


def pr_url(destination: PublishDestination, number: int | None) -> str | None:
    return f"{repo_url(destination)}/pull/{number}" if number else None


def label(destination: PublishDestination) -> str:
    return f"{destination.gh_owner}/{destination.repo}@{destination.branch}"


def _iso_z(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def front_matter(
    *,
    title: str,
    slug: str,
    post_id: uuid.UUID,
    revision: int,
    category_path: Sequence[str],
    tag_names: Sequence[str],
    created_at: datetime,
    updated_at: datetime,
) -> str:
    def dump(value: Any) -> str:
        return json.dumps(value, ensure_ascii=False)

    lines = [
        "---",
        f"title: {dump(title or '제목 없음')}",
        f"slug: {dump(slug)}",
        f"post_id: {dump(str(post_id))}",
        f"revision: {revision}",
    ]
    if category_path:
        lines.append(f"category: {dump('/'.join(category_path))}")
    lines += [
        f"tags: {dump(list(tag_names))}",
        f"created_at: {dump(_iso_z(created_at))}",
        f"updated_at: {dump(_iso_z(updated_at))}",
        "---",
    ]
    return "\n".join(lines) + "\n"


def build_markdown(front: str, body: str) -> bytes:
    """front matter + blank line + body; UTF-8, LF, exactly one trailing newline."""
    text = body.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    return (front + ("\n" + text + "\n" if text else "")).encode("utf-8")


def canonical_json(value: Any) -> str:
    """RFC 8785 for the values used here (ASCII keys, strings, integers, booleans)."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def preview_hash(
    *,
    post_id: uuid.UUID,
    revision: int,
    content_hash: str,
    destination_id: uuid.UUID,
    mode: str,
    converter_version: str,
    files: Sequence[Mapping[str, Any]],
) -> str:
    body = {
        "v": SERVICE_VERSION,
        "post_id": str(post_id),
        "revision": revision,
        "content_hash": content_hash,
        "destination_id": str(destination_id),
        "mode": mode,
        "converter_version": converter_version,
        "files": [
            {"path": f["path"], "sha256": f["sha256"], "size": f["size"]}
            for f in sorted(files, key=lambda f: f["path"])
        ],
    }
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()


def commit_message(title: str, revision: int, post_id: uuid.UUID) -> str:
    return f'docs(post): publish "{_short(title)}" (r{revision})\n\npost_id: {post_id}'


def unpublish_message(title: str, post_id: uuid.UUID) -> str:
    return f'docs(post): unpublish "{_short(title)}"\n\npost_id: {post_id}'


def _short(title: str) -> str:
    clean = " ".join((title or "제목 없음").split()).replace('"', "'")
    return clean[:60]


def pr_branch_publish(post_id: uuid.UUID, revision: int, preview_hash_value: str) -> str:
    return f"aibw/publish/{str(post_id)[:8]}-r{revision}-{preview_hash_value[:8]}"


def pr_branch_unpublish(post_id: uuid.UUID, paths: Sequence[str]) -> str:
    digest = hashlib.sha256("\n".join(sorted(paths)).encode("utf-8")).hexdigest()
    return f"aibw/unpublish/{str(post_id)[:8]}-{digest[:8]}"


def pr_body(path: str, files: Sequence[str], *, unpublish: bool = False) -> str:
    heading = "삭제할 파일" if unpublish else "발행할 파일"
    listing = "\n".join(f"- `{p}`" for p in files)
    return f"AI Blog Workspace가 만든 요청입니다.\n\n글 파일: `{path}`\n\n{heading}:\n{listing}\n"


def encode_cursor(created_at: datetime, ident: uuid.UUID) -> str:
    raw = f"{created_at.isoformat()}|{ident}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    padded = cursor + "=" * (-len(cursor) % 4)
    stamp, ident = base64.urlsafe_b64decode(padded.encode()).decode().split("|")
    return datetime.fromisoformat(stamp), uuid.UUID(ident)

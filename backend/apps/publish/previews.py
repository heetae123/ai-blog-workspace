"""Publish preview: build, store, read and clean up (17.4)."""

from __future__ import annotations

import hashlib
import uuid
from datetime import timedelta
from typing import Any

from django.utils import timezone

from apps.accounts.interfaces import connection_status, report_connection_result
from apps.assets import interfaces as assets
from apps.converter import interfaces as converter
from apps.jobs import interfaces as jobs
from apps.posts import interfaces as posts
from apps.publish import conf, content, errors
from apps.publish.adapters import get_adapter
from apps.publish.adapters.base import GitHubError, git_blob_sha
from apps.publish.client import RepoClient
from apps.publish.dto import destination_dict, iso
from apps.publish.models import Publication, PublishDestination, PublishPreview
from shared.errors import AppError

_ISSUE_TEXT = {
    "A07_PATH_OCCUPIED": (
        "BLOCKING",
        "이 경로에 이미 다른 파일이 있습니다. 글의 slug를 바꿔 주세요.",
    ),
    "A07_ASSET_TOO_LARGE": ("BLOCKING", "자산이 너무 큽니다(하나 25 MiB, 합계 50 MiB까지)."),
    "A07_TOO_MANY_ASSETS": ("BLOCKING", "한 글에 올릴 수 있는 자산은 40개까지입니다."),
    "A07_ASSET_UNAVAILABLE": (
        "BLOCKING",
        "자산 파일을 읽을 수 없습니다. 잠시 뒤 다시 시도해 주세요.",
    ),
    "A07_REMOTE_MODIFIED": (
        "WARNING",
        "발행된 파일이 GitHub에서 바뀌었거나 없어졌습니다. 발행할 때 한 번 더 확인합니다.",
    ),
    "A07_REPO_PUBLIC": ("WARNING", "공개 저장소입니다. 누구나 글과 자산을 볼 수 있습니다."),
    "A07_OPEN_PR_EXISTS": (
        "WARNING",
        "이 글의 열린 PR이 있습니다. 새로 발행하면 PR이 하나 더 생깁니다.",
    ),
    "A07_IMAGE_METADATA": ("INFO", "이미지의 촬영 정보(EXIF)는 지워지지 않습니다."),
    "A07_REPO_PRIVATE": (
        "INFO",
        "비공개 저장소입니다. 저장소에 접근할 수 있는 사람만 볼 수 있습니다.",
    ),
    "A07_OTHER_DESTINATION": ("INFO", "이 글은 다른 저장소에도 발행된 기록이 있습니다."),
    "A07_VERSION_NOT_PRESERVED": (
        "INFO",
        "Google Drive가 연결되어 있지 않아 발행한 버전이 보존되지 않습니다.",
    ),
}


def issue(code: str, extra: str = "") -> dict[str, str]:
    severity, message = _ISSUE_TEXT[code]
    return {
        "code": code,
        "severity": severity,
        "message": message + (f" ({extra})" if extra else ""),
    }


def active_destination(owner_id: uuid.UUID) -> PublishDestination | None:
    return PublishDestination.objects.filter(owner_id=owner_id, active=True).first()


def is_fixed(pub: Publication | None) -> bool:
    """The path of a publication is fixed once something was written (17.3)."""
    return (
        pub is not None
        and bool(pub.path)
        and pub.state != "UNPUBLISHED"
        and (bool(pub.blob_sha) or (pub.state == "PR_OPEN" and pub.operation == "PUBLISH"))
    )


def preview_dict(p: PublishPreview) -> dict[str, Any]:
    raw = bytes(p.markdown_bytes) if p.markdown_bytes else b""
    return {
        "id": str(p.id),
        "post_id": str(p.post_id),
        "revision": p.revision,
        "content_hash": p.content_hash,
        "destination": destination_dict(p.destination),
        "mode": p.mode,
        "action": p.action,
        "path": p.path,
        "file_url": p.file_url,
        "markdown": raw.decode("utf-8"),
        "files": p.files,
        "asset_ids": p.asset_ids,
        "warnings": p.warnings,
        "issues": p.issues,
        "blocked": p.blocked,
        "base_commit_sha": p.base_commit_sha,
        "preview_hash": p.preview_hash,
        "converter_version": p.converter_version,
        "created_at": iso(p.created_at),
        "expires_at": iso(p.expires_at),
    }


def cleanup_previews() -> int:
    """Delete previews nobody used for the TTL, and those of finished or vanished jobs (17.4)."""
    now = timezone.now()
    deleted, _ = PublishPreview.objects.filter(job_id__isnull=True, expires_at__lt=now).delete()
    for p in PublishPreview.objects.filter(job_id__isnull=False, expires_at__lt=now):
        try:
            state = jobs.get_job(p.job_id, actor_id=p.owner_id).state  # type: ignore[arg-type]
        except AppError:
            state = "CANCELLED"  # purged by retention
        if state in ("SUCCESS", "CANCELLED"):
            p.delete()
            deleted += 1
    return deleted


def release_job_preview(job_id: uuid.UUID) -> int:
    """The job finished (SUCCESS or CANCELLED): drop the stored Markdown bytes (17.4)."""
    deleted, _ = PublishPreview.objects.filter(job_id=job_id).delete()
    return deleted


def purge_post_previews(owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    deleted, _ = PublishPreview.objects.filter(owner_id=owner_id, post_id=post_id).delete()
    return deleted


def get_preview(owner_id: uuid.UUID, preview_id: uuid.UUID) -> dict[str, Any]:
    p = (
        PublishPreview.objects.select_related("destination")
        .filter(owner_id=owner_id, id=preview_id)
        .first()
    )
    if p is None or (p.job_id is None and p.expires_at <= timezone.now()):
        raise errors.not_found()
    return preview_dict(p)


def _asset_problem(owner_id: uuid.UUID, asset_id: uuid.UUID, limit: int) -> bytes | None:
    try:
        return assets.read_asset_bytes(owner_id, asset_id, max_bytes=limit)
    except AppError as exc:
        if exc.code in ("A06_ASSET_UNAVAILABLE", "A06_FILE_TOO_LARGE"):
            return None
        raise


def create_preview(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> dict[str, Any]:
    cleanup_previews()
    dest = active_destination(owner_id)
    if dest is None:
        raise errors.not_configured()
    post = posts.authorized_post(owner_id, post_id, allow_trashed=False)
    if revision < 1 or revision != post.revision:
        raise errors.revision_conflict(
            post.revision, post.content_hash, post.updated_at.isoformat(), revision
        )
    snapshot = posts.read_document(owner_id, post_id)
    if snapshot.revision != revision:
        raise errors.revision_conflict(
            post.revision, post.content_hash, post.updated_at.isoformat(), revision
        )
    meta = posts.read_post_meta(owner_id, post_id)
    pub = Publication.objects.filter(post_id=post_id, destination=dest).first()
    fixed = is_fixed(pub)
    path = (
        pub.path
        if fixed and pub is not None
        else content.post_path(dest.posts_dir, meta.slug or f"post-{str(post_id)[:8]}")
    )

    issues: list[dict[str, str]] = []
    document = dict(snapshot.document)
    asset_ids = _unique_uuids(document.get("asset_ids") or [])
    views = assets.list_assets(owner_id, asset_ids)
    per_limit, total_limit = conf.asset_max_bytes(), conf.total_max_bytes()
    hard_blocked = False
    if len(asset_ids) > conf.MAX_ASSETS:
        issues.append(issue("A07_TOO_MANY_ASSETS"))
        hard_blocked = True
    oversized = [v for v in views if v.size > per_limit]
    if oversized or sum(v.size for v in views) > total_limit:
        issues.append(issue("A07_ASSET_TOO_LARGE"))
        hard_blocked = True

    prepared = []
    raw_assets: dict[uuid.UUID, bytes] = {}
    if not hard_blocked:
        prepared = assets.prepare_publish_assets(owner_id, asset_ids)
        for pa in prepared:
            data = _asset_problem(owner_id, pa.asset_id, per_limit)
            if data is None or hashlib.sha256(data).hexdigest() != pa.sha256:
                issues.append(issue("A07_ASSET_UNAVAILABLE"))
                hard_blocked = True
                break
            raw_assets[pa.asset_id] = data

    warnings: list[dict[str, Any]] = []
    converter_blocked = False
    markdown = b""
    version = converter.converter_version()
    if not hard_blocked:
        asset_paths = {
            str(pa.asset_id): content.relative_asset_path(
                dest.posts_dir, dest.assets_dir, pa.publish_name
            )
            for pa in prepared
        }
        result = converter.document_to_github_markdown(document, asset_paths)
        version = result["converter_version"]
        warnings = [dict(w) for w in result["warnings"]]
        converter_blocked = bool(result["blocked"])
        if not converter_blocked:
            front = content.front_matter(
                title=meta.title,
                slug=meta.slug,
                post_id=post_id,
                revision=revision,
                category_path=meta.category_path,
                tag_names=meta.tag_names,
                created_at=meta.created_at,
                updated_at=meta.updated_at,
            )
            markdown = content.build_markdown(front, result.get("content", ""))

    files: list[dict[str, Any]] = []
    if markdown:
        files.append(
            _file_entry(path, "POST", None, markdown, hashlib.sha256(markdown).hexdigest())
        )
    for pa in prepared if not hard_blocked else []:
        data = raw_assets[pa.asset_id]
        files.append(
            _file_entry(
                content.asset_path(dest.assets_dir, pa.publish_name),
                "ASSET",
                str(pa.asset_id),
                data,
                pa.sha256,
            )
        )
    files.sort(key=lambda f: f["path"])

    base_commit = _inspect_remote(owner_id, dest, pub, fixed, path, files, issues)
    if any(pa.kind == "IMAGE" for pa in prepared):
        issues.append(issue("A07_IMAGE_METADATA"))
    if _other_destination_has(owner_id, post_id, dest):
        issues.append(issue("A07_OTHER_DESTINATION"))
    if connection_status(owner_id, "GOOGLE_DRIVE").status != "CONNECTED":
        issues.append(issue("A07_VERSION_NOT_PRESERVED"))

    blocked = (
        converter_blocked
        or any(i["severity"] == "BLOCKING" for i in issues)
        or any(w["severity"] == "BLOCKING" for w in warnings)
    )
    changes = [f["change"] for f in files]
    action = "CREATE"
    if files and all(c == "UNCHANGED" for c in changes):
        action = "UNCHANGED"
    elif fixed:
        action = "UPDATE"
    digest = content.preview_hash(
        post_id=post_id,
        revision=revision,
        content_hash=snapshot.content_hash,
        destination_id=dest.id,
        mode=dest.mode,
        converter_version=version,
        files=files,
    )
    now = timezone.now()
    preview = PublishPreview.objects.create(
        owner_id=owner_id,
        post_id=post_id,
        destination=dest,
        revision=revision,
        content_hash=snapshot.content_hash,
        mode=dest.mode,
        action=action,
        path=path,
        file_url=content.file_url(dest, path),
        markdown_bytes=markdown or None,
        files=files,
        asset_ids=sorted(f["asset_id"] for f in files if f["kind"] == "ASSET"),
        warnings=warnings,
        issues=issues,
        blocked=blocked,
        base_commit_sha=base_commit,
        preview_hash=digest,
        converter_version=version,
        created_at=now,
        expires_at=now + timedelta(seconds=conf.preview_ttl_seconds()),
    )
    return preview_dict(preview)


def _unique_uuids(raw: list[Any]) -> list[uuid.UUID]:
    seen: dict[uuid.UUID, None] = {}
    for item in raw:
        try:
            seen[uuid.UUID(str(item))] = None
        except ValueError:
            continue
    return list(seen)


def _file_entry(
    path: str, kind: str, asset_id: str | None, data: bytes, sha256: str
) -> dict[str, Any]:
    return {
        "path": path,
        "kind": kind,
        "asset_id": asset_id,
        "size": len(data),
        "sha256": sha256,
        "blob_sha": git_blob_sha(data),
        "change": "ADD",
    }


def _other_destination_has(
    owner_id: uuid.UUID, post_id: uuid.UUID, dest: PublishDestination
) -> bool:
    others = Publication.objects.filter(owner_id=owner_id, post_id=post_id).exclude(
        destination=dest
    )
    return any(o.blob_sha or o.state == "PR_OPEN" for o in others)


def _inspect_remote(
    owner_id: uuid.UUID,
    dest: PublishDestination,
    pub: Publication | None,
    fixed: bool,
    path: str,
    files: list[dict[str, Any]],
    issues: list[dict[str, str]],
) -> str:
    """Read the branch head and the current blob of every path (17.4). Fills ``change`` of the
    files and the remote-dependent issues; returns the head commit."""
    client = RepoClient(get_adapter(owner_id), dest)
    try:
        info = client.call("get_repository", dest.gh_owner, dest.repo)
        head = client.head()
        remote = {f["path"]: client.blob_sha(head.commit_sha, f["path"]) for f in files}
        post_remote = remote[path] if path in remote else client.blob_sha(head.commit_sha, path)
        open_pr = False
        if (
            pub is not None
            and pub.pr_number
            and pub.state == "PR_OPEN"
            and pub.operation == "PUBLISH"
        ):
            open_pr = client.pull_request(pub.pr_number).state == "OPEN"
    except GitHubError as exc:
        raise errors.http_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GITHUB", "OK")
    dest.private = info.private
    dest.verified_at = timezone.now()
    dest.save(update_fields=["private", "verified_at"])
    for f in files:
        remote_sha = remote[f["path"]]
        f["change"] = (
            "ADD"
            if remote_sha is None
            else "UNCHANGED"
            if remote_sha == f["blob_sha"]
            else "MODIFY"
        )
    post_file = next((f for f in files if f["kind"] == "POST"), None)
    if (
        not fixed
        and post_remote is not None
        and (post_file is None or post_remote != post_file["blob_sha"])
    ):
        issues.append(issue("A07_PATH_OCCUPIED"))
    if pub is not None and pub.blob_sha and post_remote != pub.blob_sha:
        issues.append(issue("A07_REMOTE_MODIFIED"))
    issues.append(issue("A07_REPO_PRIVATE" if info.private else "A07_REPO_PUBLIC"))
    if open_pr:
        issues.append(issue("A07_OPEN_PR_EXISTS"))
    return head.commit_sha

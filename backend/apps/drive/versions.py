"""Preserved versions (14.8) and ``VERSION_PRESERVE`` / ``VERSION_RESTORE`` (14.5).

No automatic copies exist (AUD-08). A version is ``versions/<revision>.json``: the exact bytes of
that revision's original, created once and never rewritten.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime
from typing import Any

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.interfaces import report_connection_result
from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import (
    JSON_MIME,
    DriveAdapter,
    DriveConflict,
    DriveError,
    DriveNotFound,
)
from apps.drive.dto import VersionView
from apps.drive.models import DriveJobIntent, DrivePostFile, DriveVersion
from apps.drive.original import ParsedOriginal, parse_original
from apps.drive.sync import (
    ReviewNeeded,
    SyncRun,
    clear_review,
    decision_applies,
    folder_review,
    guarded,
    recover_folders,
    remote_sha256,
    start_run,
)
from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import Done, JobContext, JobRequestData, NeedsReview
from apps.posts import interfaces as posts
from apps.posts.interfaces import PostSummary
from shared.errors import AppError, ErrorCode

LABELS = ("IMPORTANT", "PUBLISHED")


def to_view(version: DriveVersion) -> VersionView:
    return VersionView(
        revision=int(version.revision),
        content_hash=version.content_hash,
        labels=tuple(sorted(version.labels)),
        title=version.title,
        size_bytes=int(version.size_bytes),
        created_at=version.created_at,
        note=version.note,
    )


def list_versions(owner_id: uuid.UUID, post_id: uuid.UUID) -> list[VersionView]:
    """Preserved versions, newest revision first, from the database only."""
    posts.authorized_post(owner_id, post_id)
    rows = DriveVersion.objects.filter(owner_id=owner_id, post_id=post_id).order_by("-revision")
    return [to_view(v) for v in rows]


def intent_of(owner_id: uuid.UUID, key: uuid.UUID) -> DriveJobIntent | None:
    return DriveJobIntent.objects.filter(owner_id=owner_id, idempotency_key=key).first()


# --- intake (validators run inside ``enqueue``'s transaction, no external call) -----------------


def validate_version_preserve(request: JobRequestData, owner_id: uuid.UUID) -> None:
    assert request.post_id is not None and request.revision is not None
    post = posts.authorized_post(owner_id, request.post_id, allow_trashed=False)
    roots.ensure_usable(owner_id)
    if DriveVersion.objects.filter(post_id=post.id, revision=request.revision).exists():
        return  # already preserved: the job only adds the label
    if request.revision != post.revision or request.revision < 1:
        raise errors.version_not_preservable()
    if post.synced_revision != request.revision:
        posts.pin_snapshot(owner_id, post.id, request.revision)


def validate_version_restore(request: JobRequestData, owner_id: uuid.UUID) -> None:
    assert request.post_id is not None and request.revision is not None
    post = posts.authorized_post(owner_id, request.post_id, allow_trashed=False)
    roots.ensure_usable(owner_id)
    if not DriveVersion.objects.filter(post_id=post.id, revision=request.revision).exists():
        raise errors.not_found()
    intent = intent_of(owner_id, request.idempotency_key)
    if intent is None or intent.base_revision is None:
        raise errors.invalid("base_revision", "base_revision이 필요합니다.")
    if intent.base_revision != post.revision:
        raise errors.revision_conflict(
            post.revision, post.content_hash, post.updated_at.isoformat(), intent.base_revision
        )
    if post.revision >= 1 and post.synced_revision != post.revision:
        posts.pin_snapshot(owner_id, post.id, post.revision)


# --- shared pieces ------------------------------------------------------------------------------


def _with_folders(
    ctx: JobContext,
    adapter: DriveAdapter,
    post: PostSummary,
    pf: DrivePostFile,
    revision: int,
    work: Any,
) -> Any:
    """Run ``work(pf)``; a gone folder asks the user (KEEP_MINE re-creates it)."""
    for first in (True, False):
        try:
            return work(roots.ensure_post_folders(adapter, ctx.owner_id, pf))
        except roots.FolderGone as gone:
            if first and decision_applies(ctx, pf, post, "EXTERNAL_DELETED", "FOLDER"):
                recover_folders(adapter, ctx.owner_id, pf, gone)
                clear_review(pf)
                continue
            raise ReviewNeeded(folder_review(post, pf, revision, gone.state)) from gone
    raise AssertionError("unreachable")


def _bytes_of_revision(
    adapter: DriveAdapter, owner_id: uuid.UUID, post: PostSummary, pf: DrivePostFile, revision: int
) -> tuple[bytes, str, str, str]:
    """(content, content_hash, file_sha256, title) of a revision that may be preserved."""
    original = posts.build_original(owner_id, post.id, revision)
    if original is not None:
        return original.content, original.content_hash, original.file_sha256, original.title
    if post.synced_revision == revision and pf.file_created and pf.file_id:
        try:
            data = adapter.download(pf.file_id)
        except DriveNotFound as exc:
            raise errors.version_not_preservable() from exc
        sha = hashlib.sha256(data).hexdigest()
        if sha != pf.file_sha256:  # changed in Drive since the last verified upload
            raise errors.version_not_preservable()
        parsed = parse_original(data, verify_hash=False)
        return data, parsed.content_hash, sha, parsed.title
    raise errors.version_not_preservable()


def _merge(version: DriveVersion, label: str, note: str) -> DriveVersion:
    labels = sorted({*version.labels, label})
    fields: dict[str, Any] = {"labels": labels}
    if note:
        fields["note"] = note[:200]
    DriveVersion.objects.filter(pk=version.pk).update(**fields)
    version.refresh_from_db()
    return version


def preserve(
    ctx: JobContext,
    post_id: uuid.UUID,
    revision: int,
    label: str,
    note: str,
    *,
    prefix: str = "",
) -> dict[str, Any]:
    """Create (or add a label to) the preserved copy of ``revision``. May raise ReviewNeeded."""
    owner = ctx.owner_id
    existing = DriveVersion.objects.filter(post_id=post_id, revision=revision).first()
    if existing is not None:
        merged = _merge(existing, label, note)
        return {"revision": revision, "labels": list(merged.labels), "created": False}
    post = posts.authorized_post(owner, post_id)
    roots.ensure_usable(owner)
    adapter = get_adapter(owner)
    pf = roots.post_file(owner, post_id)

    def work(folders: DrivePostFile) -> dict[str, Any]:
        ctx.set_step(f"{prefix}load_snapshot")
        content, content_hash, sha, title = _bytes_of_revision(
            adapter, owner, post, folders, revision
        )
        reserved = ctx.completed(f"{prefix}reserve_version_file_id")
        if reserved is None:
            (new_id,) = adapter.generate_ids(1)
            reserved = {"file_id": new_id}
            ctx.checkpoint(f"{prefix}reserve_version_file_id", reserved)
        file_id = str(reserved["file_id"])
        ctx.check_cancelled()
        ctx.set_step(f"{prefix}create_version_file")
        assert folders.versions_folder_id
        props = {
            "aibw_kind": "post_version",
            "aibw_env": _env(),
            "aibw_post_id": str(post_id),
            "aibw_revision": str(revision),
            "aibw_content_hash": content_hash,
            "aibw_file_sha256": sha,
            "aibw_labels": label,
        }
        try:
            adapter.create_file(
                file_id=file_id,
                name=f"{revision}.json",
                parent_id=folders.versions_folder_id,
                content=content,
                mime_type=JSON_MIME,
                app_properties=props,
                description=title,
            )
        except DriveConflict:
            pass  # created by an earlier attempt; verified below
        except DriveNotFound as exc:
            gone = roots.diagnose_missing(adapter, owner, folders)
            if gone is None:
                raise errors.to_app_error(exc, owner) from exc
            raise gone from exc
        ctx.set_step(f"{prefix}verify_version")
        remote = adapter.get_file(file_id)
        if remote_sha256(adapter, remote) != sha:
            raise errors.verify_mismatch()
        ctx.checkpoint(f"{prefix}verify_version", {"file_id": file_id})
        return _record(
            owner, post_id, revision, file_id, sha, content_hash, label, note, title, len(content)
        )

    return dict(_with_folders(ctx, adapter, post, pf, revision, work))


def _env() -> str:
    from django.conf import settings

    return str(settings.APP_ENV)


def _record(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    file_id: str,
    sha: str,
    content_hash: str,
    label: str,
    note: str,
    title: str,
    size: int,
) -> dict[str, Any]:
    try:
        with transaction.atomic():
            DriveVersion.objects.create(
                post_id=post_id,
                owner_id=owner_id,
                revision=revision,
                file_id=file_id,
                file_sha256=sha,
                content_hash=content_hash,
                labels=[label],
                note=note[:200],
                title=title[:250],
                size_bytes=size,
                created_at=timezone.now(),
            )
        created = True
        labels = [label]
    except IntegrityError:  # two jobs for the same revision: one copy, both labels
        version = DriveVersion.objects.get(post_id=post_id, revision=revision)
        labels = list(_merge(version, label, note).labels)
        created = False
    report_connection_result(owner_id, "GOOGLE_DRIVE", "OK")
    return {"revision": revision, "labels": labels, "created": created, "file_id": file_id}


# --- executors ------------------------------------------------------------------------------------


def handle_version_preserve(ctx: JobContext) -> Done | NeedsReview:
    assert ctx.request.post_id is not None and ctx.request.revision is not None
    post_id, revision = ctx.request.post_id, ctx.request.revision
    ctx.set_step("load_intent")
    intent = intent_of(ctx.owner_id, ctx.request.idempotency_key)
    label = intent.label if intent and intent.label in LABELS else "IMPORTANT"
    note = intent.note if intent else ""
    ctx.checkpoint("load_intent", {"label": label})
    start_run(ctx, post_id)

    def work() -> Done:
        summary = preserve(ctx, post_id, revision, label, note)
        ctx.set_step("record")
        _mark_idle(ctx.owner_id, post_id)
        return Done({"post_id": str(post_id), **summary})

    return guarded(ctx, post_id, work)


def _mark_idle(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    """A finished version job leaves the post's sync state as it truly is."""
    from apps.drive.sync import save

    pf = roots.post_file(owner_id, post_id)
    post = posts.authorized_post(owner_id, post_id)
    synced = post.synced_revision is not None and post.synced_revision == post.revision
    pending = (pf.pending_revision or 0) > (post.synced_revision or 0)
    save(
        pf,
        sync_state="SYNCED"
        if synced or post.revision == 0
        else ("SYNCING" if pending else "NOT_SYNCED"),
        last_error_code="",
    )


def handle_version_restore(ctx: JobContext) -> Done | NeedsReview:
    assert ctx.request.post_id is not None and ctx.request.revision is not None
    post_id, version_revision = ctx.request.post_id, ctx.request.revision
    ctx.set_step("load_intent")
    intent = intent_of(ctx.owner_id, ctx.request.idempotency_key)
    if intent is None or intent.base_revision is None:
        raise errors.invalid("base_revision", "복원 요청 정보를 찾을 수 없습니다.")
    ctx.checkpoint("load_intent", {"base_revision": intent.base_revision})
    start_run(ctx, post_id)
    return guarded(
        ctx,
        post_id,
        lambda: _restore(
            ctx, post_id, version_revision, intent.base_revision or 0, intent.preserve_current
        ),
    )


def _restore(
    ctx: JobContext,
    post_id: uuid.UUID,
    version_revision: int,
    base_revision: int,
    preserve_current: bool,
) -> Done | NeedsReview:
    owner = ctx.owner_id
    # 1. sync_current: the revision the user is looking at must be safe in Drive first.
    if ctx.completed("sync_current") is None:
        post = posts.authorized_post(owner, post_id)
        if base_revision >= 1 and (post.synced_revision or 0) < base_revision:
            outcome = SyncRun(ctx, post_id, base_revision, prefix="sync_current_").run()
            if isinstance(outcome, NeedsReview):
                return outcome
            if outcome.summary.get("accepted_remote"):
                raise _changed(owner, post_id, base_revision)
        ctx.checkpoint("sync_current", {"base_revision": base_revision})
    # 2. preserve_current
    if preserve_current and base_revision >= 1 and ctx.completed("preserve_current") is None:
        preserve(
            ctx,
            post_id,
            base_revision,
            "IMPORTANT",
            "복원 전 자동 보존",
            prefix="preserve_current_",
        )
        ctx.checkpoint("preserve_current", {"revision": base_revision})
    # 3. download_version
    applied = ctx.completed("apply")
    if applied is None:
        parsed = _download_version(ctx, post_id, version_revision)
        ctx.checkpoint("download_version", {"revision": version_revision})
        # 4. apply: a new revision; if the post moved meanwhile this is a 409 and nothing is lost
        ack = posts.apply_external_document(
            owner,
            post_id,
            base_revision=base_revision,
            document=parsed.document,
            origin="VERSION_RESTORE",
            idempotency_key=uuid.uuid5(ctx.job_id, "restore_apply"),
        )
        applied = {"new_revision": ack.revision, "changed": ack.changed}
        ctx.checkpoint("apply", applied)
    new_revision = int(applied["new_revision"])
    # 5. sync_restored
    post = posts.authorized_post(owner, post_id)
    deferred = False
    if new_revision >= 1 and (post.synced_revision or 0) < new_revision:
        if post.revision != new_revision:
            deferred = True  # edited again meanwhile: the scheduler uploads the newer revision
        else:
            try:
                posts.prepare_sync(owner, post_id, new_revision)
            except AppError as exc:
                if exc.code != "REVISION_CONFLICT":
                    raise
                deferred = True
            if not deferred:
                outcome = SyncRun(ctx, post_id, new_revision, prefix="sync_restored_").run()
                if isinstance(outcome, NeedsReview):
                    return outcome
    _mark_idle(owner, post_id)
    return Done(
        {
            "post_id": str(post_id),
            "restored_from": version_revision,
            "new_revision": new_revision,
            "sync": "DEFERRED" if deferred else "DONE",
        }
    )


def _changed(owner_id: uuid.UUID, post_id: uuid.UUID, base_revision: int) -> AppError:
    post = posts.authorized_post(owner_id, post_id)
    return errors.revision_conflict(
        post.revision, post.content_hash, post.updated_at.isoformat(), base_revision
    )


def _download_version(ctx: JobContext, post_id: uuid.UUID, revision: int) -> ParsedOriginal:
    version = DriveVersion.objects.get(post_id=post_id, revision=revision)
    adapter = get_adapter(ctx.owner_id)
    try:
        data = adapter.download(version.file_id)
    except DriveNotFound as exc:
        raise errors.original_missing() from exc
    return verify_version_bytes(data, version)


def verify_version_bytes(data: bytes, version: DriveVersion) -> ParsedOriginal:
    parsed = parse_original(data)
    if (
        hashlib.sha256(data).hexdigest() != version.file_sha256
        or parsed.revision != version.revision
        or parsed.content_hash != version.content_hash
        or parsed.post_id != version.post_id
    ):
        raise errors.original_invalid()
    return parsed


def read_version(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> dict[str, Any]:
    """``GET /posts/{id}/versions/{revision}``: download, verify, return the body."""
    posts.authorized_post(owner_id, post_id)
    version = DriveVersion.objects.filter(
        owner_id=owner_id, post_id=post_id, revision=revision
    ).first()
    if version is None:
        raise errors.not_found()
    roots.ensure_usable(owner_id)
    adapter = get_adapter(owner_id)
    try:
        data = adapter.download(version.file_id)
        parsed = verify_version_bytes(data, version)
    except DriveNotFound as exc:
        raise errors.original_missing() from exc
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    body: dict[str, Any] = {
        "post_id": str(post_id),
        "revision": revision,
        "content_hash": version.content_hash,
        "labels": sorted(version.labels),
        "title": parsed.title[:250],
        "created_at": _iso(version.created_at),
        "converter_version": parsed.converter_version,
        "document": dict(parsed.document),
        "fetched_at": timezone.now().isoformat(),
    }
    if version.note:
        body["note"] = version.note
    return body


def _iso(value: datetime) -> str:
    return value.isoformat()


# --- HTTP / A09 entry points (14.5: the only places that file a version job)


def _replay(
    owner_id: uuid.UUID,
    intent: DriveJobIntent,
    same: bool,
) -> jobs.JobView:
    """Same key and request: the first result again; same key, other request: 409."""
    if not same:
        raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST)
    if intent.job_id is not None:
        return jobs.get_job(intent.job_id, actor_id=owner_id)
    raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST)


def request_preserve(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    label: str,
    note: str,
    key: uuid.UUID,
) -> jobs.JobView:
    """File a ``VERSION_PRESERVE`` job. ``POST /posts/{id}/versions`` (IMPORTANT) and the publish
    flow (PUBLISHED) call this; clients cannot use ``POST /jobs`` for it."""
    intent = intent_of(owner_id, key)
    if intent is not None:
        same = (intent.kind, intent.post_id, intent.revision, intent.label) == (
            "VERSION_PRESERVE",
            post_id,
            revision,
            label,
        )
        return _replay(owner_id, intent, same)
    with transaction.atomic():
        intent = DriveJobIntent.objects.create(
            owner_id=owner_id,
            idempotency_key=key,
            kind="VERSION_PRESERVE",
            post_id=post_id,
            revision=revision,
            label=label,
            note=note[:200],
        )
        view = jobs.enqueue(
            JobRequestData(
                kind="VERSION_PRESERVE", idempotency_key=key, post_id=post_id, revision=revision
            ),
            owner_id=owner_id,
            origin="internal",
            dedupe_key=f"VERSION_PRESERVE:{post_id}:{revision}:{label}",
        )
        DriveJobIntent.objects.filter(pk=intent.pk).update(job_id=view.id)
    return view


def request_restore(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    base_revision: int,
    preserve_current: bool,
    key: uuid.UUID,
) -> jobs.JobView:
    """File a ``VERSION_RESTORE`` job (the only entry point, 14.5)."""
    intent = intent_of(owner_id, key)
    if intent is not None:
        same = (
            intent.kind,
            intent.post_id,
            intent.revision,
            intent.base_revision,
            intent.preserve_current,
        ) == ("VERSION_RESTORE", post_id, revision, base_revision, preserve_current)
        return _replay(owner_id, intent, same)
    with transaction.atomic():
        intent = DriveJobIntent.objects.create(
            owner_id=owner_id,
            idempotency_key=key,
            kind="VERSION_RESTORE",
            post_id=post_id,
            revision=revision,
            base_revision=base_revision,
            preserve_current=preserve_current,
        )
        view = jobs.enqueue(
            JobRequestData(
                kind="VERSION_RESTORE", idempotency_key=key, post_id=post_id, revision=revision
            ),
            owner_id=owner_id,
            origin="internal",
        )
        DriveJobIntent.objects.filter(pk=intent.pk).update(job_id=view.id)
    return view

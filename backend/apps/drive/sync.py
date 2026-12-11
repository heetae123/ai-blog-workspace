"""``DRIVE_SYNC`` (14.5) and the conflict review (14.7).

Steps: ``load_snapshot`` -> ``ensure_folders`` -> ``check_remote`` -> ``upload`` -> ``verify`` ->
``record``. Every step is idempotent against the database row and Drive itself, so a retry (after
a lost response, a crash, ``retry`` or a ``resolve`` decision) simply runs again from the top and
skips what is already true; checkpoints only make the progress visible.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from django.conf import settings
from django.db import transaction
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
    DrivePermissionError,
    DriveTooLarge,
    RemoteFile,
)
from apps.drive.models import DrivePostFile
from apps.drive.original import ParsedOriginal, parse_original
from apps.jobs.interfaces import Done, JobContext, NeedsReview
from apps.posts import interfaces as posts
from apps.posts.interfaces import ExternalRef, OriginalFile, PostSummary
from shared.errors import AppError

DOCUMENT_NAME = "document.json"
MAX_ATTEMPTS = 5  # registration max_attempts; the executor marks FAILED on the last one

MESSAGES = {
    ("EXTERNAL_MODIFIED", "DOCUMENT"): (
        "Google Drive의 원본 파일이 서비스 밖에서 수정되었습니다. "
        "어느 쪽 내용을 유지할지 선택해 주세요."
    ),
    ("EXTERNAL_DELETED", "DOCUMENT"): (
        "Google Drive의 원본 파일이 삭제되었거나 휴지통에 있습니다. "
        "서비스의 본문으로 다시 만들까요?"
    ),
    ("EXTERNAL_DELETED", "FOLDER"): (
        "Google Drive의 원본 폴더가 삭제되었거나 휴지통에 있습니다. 폴더를 다시 만들고 올릴까요?"
    ),
    ("PERMISSION_CHANGED", "DOCUMENT"): (
        "Google Drive가 접근 권한을 거부했습니다. 권한을 확인한 뒤 다시 시도해 주세요."
    ),
}


class ReviewNeeded(Exception):  # noqa: N818
    """Carries the ``NeedsReview`` out of nested helpers."""

    def __init__(self, review: NeedsReview) -> None:
        super().__init__(review.reason)
        self.review = review


@dataclass
class Remote:
    """What the user is told about the Drive file in a review (14.7 ``remote_*`` keys)."""

    state: str  # MODIFIED | TRASHED | MISSING | UNREADABLE
    file: RemoteFile | None = None
    parsed: ParsedOriginal | None = None
    parseable: bool = False


def save(pf: DrivePostFile, **fields: Any) -> None:
    """Update the row (and the in-memory copy) without clobbering other columns."""
    fields["updated_at"] = timezone.now()
    DrivePostFile.objects.filter(pk=pf.pk).update(**fields)
    for name, value in fields.items():
        setattr(pf, name, value)


def remote_sha256(adapter: DriveAdapter, remote: RemoteFile) -> str:
    """Drive's ``sha256Checksum`` or, when Drive gives none, the hash of the downloaded bytes."""
    return remote.sha256 or hashlib.sha256(adapter.download(remote.id)).hexdigest()


def post_original_props(original: OriginalFile) -> dict[str, str]:
    return {
        "aibw_kind": "post_original",
        "aibw_env": settings.APP_ENV,
        "aibw_post_id": str(original.post_id),
        "aibw_revision": str(original.revision),
        "aibw_content_hash": original.content_hash,
        "aibw_file_sha256": original.file_sha256,
    }


def read_remote(adapter: DriveAdapter, file: RemoteFile, post_id: uuid.UUID) -> Remote:
    """Download and parse the remote original; ``UNREADABLE`` when it is not a valid one."""
    remote = Remote(state="MODIFIED", file=file)
    try:
        data = adapter.download(file.id)
        parsed = parse_original(data)
    except (DriveTooLarge, DriveNotFound):
        remote.state = "UNREADABLE"
        return remote
    except AppError as exc:
        if exc.code != "A05_ORIGINAL_INVALID":
            raise
        remote.state = "UNREADABLE"
        return remote
    if parsed.post_id != post_id:
        remote.state = "UNREADABLE"
        return remote
    remote.parsed = parsed
    remote.parseable = True
    return remote


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def clear_review(pf: DrivePostFile) -> None:
    save(
        pf,
        review_reason="",
        review_target="",
        review_fingerprint="",
        review_local_revision=None,
    )


def decision_applies(
    ctx: JobContext,
    pf: DrivePostFile,
    post: PostSummary,
    reason: str,
    target: str,
    *,
    decision: str = "KEEP_MINE",
    fingerprint: str | None = None,
) -> bool:
    """True when the user's resolution applies to exactly what they were shown: same reason and
    target, same post revision and, for a modified file, the same remote fingerprint (14.7).
    Anything else is a new situation and gets a new review."""
    return bool(
        ctx.resolution is not None
        and ctx.resolution.decision == decision
        and pf.review_reason == reason
        and pf.review_target == target
        and pf.review_local_revision == post.revision
        and (fingerprint is None or pf.review_fingerprint == fingerprint)
    )


def review_details(
    post: PostSummary,
    pf: DrivePostFile,
    job_revision: int,
    target: str,
    remote: Remote | None,
    fingerprint: str | None,
) -> dict[str, Any]:
    file = remote.file if remote else None
    parsed = remote.parsed if remote else None
    return {
        "target": target,
        "post_id": str(post.id),
        "local_title": post.title,
        "local_revision": post.revision,
        "local_content_hash": post.content_hash,
        "local_saved_at": _iso(post.updated_at),
        "job_revision": job_revision,
        "synced_revision": pf.synced_revision,
        "synced_content_hash": pf.content_hash or None,
        "synced_at": _iso(pf.verified_at),
        "remote_state": remote.state if remote else "MISSING",
        "remote_file_id": file.id if file else (pf.file_id if target == "DOCUMENT" else None),
        "remote_label": file.name if file else None,
        "remote_modified_at": _iso(file.modified_time) if file else None,
        "remote_size_bytes": file.size if file else None,
        "remote_parseable": bool(remote and remote.parseable),
        "remote_revision": parsed.revision if parsed else None,
        "remote_content_hash": parsed.content_hash if parsed else None,
        "remote_fingerprint": fingerprint,
    }


def raise_review(
    pf: DrivePostFile,
    post: PostSummary,
    reason: str,
    target: str,
    options: tuple[Any, ...],
    details: dict[str, Any],
    fingerprint: str,
) -> NeedsReview:
    save(
        pf,
        sync_state="REVIEW_REQUIRED",
        last_error_code="",
        review_reason=reason,
        review_target=target,
        review_fingerprint=fingerprint,
        review_local_revision=post.revision,
    )
    return NeedsReview(
        reason=reason,  # type: ignore[arg-type]
        options=options,
        message=MESSAGES[(reason, target)],
        details=details,
    )


def folder_review(
    post: PostSummary, pf: DrivePostFile, job_revision: int, state: str
) -> NeedsReview:
    details = review_details(post, pf, job_revision, "FOLDER", None, None)
    details["remote_state"] = state
    return raise_review(pf, post, "EXTERNAL_DELETED", "FOLDER", ("KEEP_MINE",), details, "")


def recover_folders(
    adapter: DriveAdapter, owner_id: uuid.UUID, pf: DrivePostFile, gone: roots.FolderGone
) -> None:
    """Apply KEEP_MINE for a gone folder: new root (everything below it is re-created by the next
    syncs) or, when only the post's folder is gone, new folders for this post."""
    if gone.scope == "ROOT":
        roots.recreate_root(adapter, owner_id)
    else:
        roots.recreate_post_folders(adapter, owner_id, pf)
    pf.refresh_from_db()


class SyncRun:
    """One execution of the upload of ``revision`` (also used inline by ``VERSION_RESTORE``)."""

    def __init__(
        self, ctx: JobContext, post_id: uuid.UUID, revision: int, *, prefix: str = ""
    ) -> None:
        self.ctx = ctx
        self.owner = ctx.owner_id
        self.post_id = post_id
        self.revision = revision
        self.prefix = prefix
        self.skip_upload = False
        self.created = False

    # --- entry ---------------------------------------------------------------------------
    def run(self) -> Done | NeedsReview:
        ctx = self.ctx
        ctx.set_step(self._step("load_snapshot"))
        self.post: PostSummary = posts.authorized_post(self.owner, self.post_id)
        self.pf = roots.post_file(self.owner, self.post_id)
        done_before = max(self.post.synced_revision or -1, self.pf.synced_revision or -1)
        if done_before >= self.revision:
            reason = "ALREADY_SYNCED" if done_before == self.revision else "NEWER_ALREADY_SYNCED"
            return Done(
                {"skipped": reason, "post_id": str(self.post_id), "revision": self.revision}
            )
        original = posts.build_original(self.owner, self.post_id, self.revision)
        if original is None:  # verified meanwhile (snapshot cleaned) or the post is gone
            return Done({"skipped": "ALREADY_SYNCED", "post_id": str(self.post_id)})
        self.original = original
        ctx.checkpoint(
            self._step("load_snapshot"),
            {"revision": self.revision, "content_hash": original.content_hash},
        )
        roots.ensure_usable(self.owner)
        self.adapter = get_adapter(self.owner)
        try:
            return self._with_folder_recovery()
        except ReviewNeeded as needed:
            return needed.review

    def _step(self, name: str) -> str:
        return f"{self.prefix}{name}"

    # --- folder recovery (EXTERNAL_DELETED target=FOLDER) --------------------------------
    def _with_folder_recovery(self) -> Done | NeedsReview:
        try:
            return self._attempt()
        except roots.FolderGone as gone:
            if not decision_applies(self.ctx, self.pf, self.post, "EXTERNAL_DELETED", "FOLDER"):
                raise ReviewNeeded(
                    folder_review(self.post, self.pf, self.revision, gone.state)
                ) from gone
            recover_folders(self.adapter, self.owner, self.pf, gone)
            clear_review(self.pf)
        try:
            return self._attempt()
        except roots.FolderGone as again:
            raise ReviewNeeded(
                folder_review(self.post, self.pf, self.revision, again.state)
            ) from again

    def _consume(self, reason: str, target: str, *, fingerprint: str | None = None) -> bool:
        """KEEP_MINE applies to this situation: forget the review and go on."""
        applies = decision_applies(
            self.ctx, self.pf, self.post, reason, target, fingerprint=fingerprint
        )
        if applies:
            clear_review(self.pf)
        return applies

    # --- the steps -----------------------------------------------------------------------
    def _attempt(self) -> Done | NeedsReview:
        ctx = self.ctx
        ctx.set_step(self._step("ensure_folders"))
        self.pf = roots.ensure_post_folders(self.adapter, self.owner, self.pf)
        ctx.checkpoint(self._step("ensure_folders"), {"post_folder_id": self.pf.post_folder_id})
        outcome = self._check_remote()
        if outcome is not None:
            return outcome
        if not self.skip_upload:
            ctx.check_cancelled()
            self._upload()
        remote = self._verify()
        return self._record(remote)

    def _check_remote(self) -> Done | NeedsReview | None:
        pf = self.pf
        self.ctx.set_step(self._step("check_remote"))
        if not pf.file_created:
            self.ctx.checkpoint(self._step("check_remote"), {"state": "NEW"})
            return None
        assert pf.file_id
        try:
            remote = self.adapter.get_file(pf.file_id)
            gone = remote.trashed
        except DriveNotFound:
            remote, gone = None, True
        if gone:
            folder = roots.diagnose_missing(self.adapter, self.owner, pf)
            if folder is not None:
                raise folder
            state = "TRASHED" if remote is not None else "MISSING"
            if self._consume("EXTERNAL_DELETED", "DOCUMENT"):
                self._new_file_id()
                self.ctx.checkpoint(self._step("check_remote"), {"state": "RECREATE"})
                return None
            raise ReviewNeeded(self._review_deleted("DOCUMENT", state, remote))
        assert remote is not None
        fingerprint = remote.fingerprint or ""
        if fingerprint == pf.fingerprint:
            self.ctx.checkpoint(self._step("check_remote"), {"state": "UNCHANGED"})
            return None
        # The fingerprint moved. Our own write whose response was lost looks the same, so
        # compare the appProperties we put there and, when known, the content hash (14.5, 3).
        props = remote.app_properties
        if (
            props.get("aibw_revision") == str(self.revision)
            and props.get("aibw_file_sha256") == self.original.file_sha256
            and remote_sha256(self.adapter, remote) == self.original.file_sha256
        ):
            self.skip_upload = True
            self.ctx.checkpoint(self._step("check_remote"), {"state": "OWN_WRITE"})
            return None
        return self._modified(remote, fingerprint)

    def _modified(self, remote: RemoteFile, fingerprint: str) -> Done | NeedsReview | None:
        if self._consume("EXTERNAL_MODIFIED", "DOCUMENT", fingerprint=fingerprint):
            self.ctx.checkpoint(self._step("check_remote"), {"state": "KEEP_MINE"})
            return None
        if decision_applies(
            self.ctx,
            self.pf,
            self.post,
            "EXTERNAL_MODIFIED",
            "DOCUMENT",
            decision="ACCEPT_REMOTE",
            fingerprint=fingerprint,
        ):
            return self._accept_remote(remote, fingerprint)
        info = read_remote(self.adapter, remote, self.post_id)
        raise ReviewNeeded(self._review_modified(info, fingerprint))

    def _new_file_id(self) -> None:
        (new_id,) = self.adapter.generate_ids(1)
        save(
            self.pf,
            file_id=new_id,
            file_created=False,
            file_sha256="",
            fingerprint="",
            head_revision_id="",
            remote_modified_at=None,
        )

    def _upload(self) -> None:
        pf, original = self.pf, self.original
        self.ctx.set_step(self._step("upload"))
        assert pf.file_id and pf.post_folder_id
        props = post_original_props(original)
        if not pf.file_created:
            try:
                remote = self.adapter.create_file(
                    file_id=pf.file_id,
                    name=DOCUMENT_NAME,
                    parent_id=pf.post_folder_id,
                    content=original.content,
                    mime_type=JSON_MIME,
                    app_properties=props,
                    description=original.title,
                )
                self.created = True
            except DriveConflict:  # created by an earlier attempt whose response was lost
                remote = self.adapter.get_file(pf.file_id)
            except DriveNotFound as exc:
                gone = roots.diagnose_missing(self.adapter, self.owner, pf)
                if gone is None:
                    raise errors.to_app_error(exc, self.owner) from exc
                raise gone from exc
            save(pf, file_created=True)
        else:
            try:
                remote = self.adapter.update_file(
                    pf.file_id,
                    content=original.content,
                    mime_type=JSON_MIME,
                    app_properties=props,
                    description=original.title,
                )
            except DriveNotFound as exc:  # vanished after check_remote: look again next attempt
                raise AppError(
                    "EXTERNAL_SERVICE_ERROR", 502, "Drive 파일을 다시 확인합니다.", True
                ) from exc
        self.ctx.checkpoint(
            self._step("upload"),
            {"file_id": pf.file_id, "head_revision_id": remote.head_revision_id or ""},
        )

    def _verify(self) -> RemoteFile:
        pf = self.pf
        self.ctx.set_step(self._step("verify"))
        assert pf.file_id
        remote = self.adapter.get_file(pf.file_id)
        sha = remote_sha256(self.adapter, remote)
        if sha != self.original.file_sha256:
            # Make our own (wrong) write the baseline so the retry re-uploads instead of asking
            # the user about a "modification" they did not make.
            save(pf, fingerprint=remote.fingerprint or "")
            raise errors.verify_mismatch()
        self.ctx.checkpoint(self._step("verify"), {"file_sha256": sha})
        return remote

    def _record(self, remote: RemoteFile) -> Done:
        pf, original = self.pf, self.original
        self.ctx.set_step(self._step("record"))
        assert pf.file_id
        now = timezone.now()
        with transaction.atomic():
            locked = DrivePostFile.objects.select_for_update().get(pk=pf.pk)
            if locked.synced_revision is not None and locked.synced_revision >= self.revision:
                return Done({"skipped": "NEWER_ALREADY_SYNCED", "post_id": str(self.post_id)})
            current = posts.authorized_post(self.owner, self.post_id)
            more_pending = (locked.pending_revision or 0) > self.revision
            state = (
                "SYNCING"
                if more_pending
                else ("SYNCED" if current.revision == self.revision else "NOT_SYNCED")
            )
            DrivePostFile.objects.filter(pk=pf.pk).update(
                file_created=True,
                file_sha256=original.file_sha256,
                fingerprint=remote.fingerprint or "",
                head_revision_id=remote.head_revision_id or "",
                remote_modified_at=remote.modified_time,
                synced_revision=self.revision,
                content_hash=original.content_hash,
                verified_at=now,
                sync_state=state,
                last_error_code="",
                review_reason="",
                review_target="",
                review_fingerprint="",
                review_local_revision=None,
                updated_at=now,
            )
            posts.reconcile_verified(
                self.owner,
                self.post_id,
                self.revision,
                original.content_hash,
                ExternalRef(pf.file_id, original.file_sha256, now),
            )
        report_connection_result(self.owner, "GOOGLE_DRIVE", "OK")
        summary = {
            "post_id": str(self.post_id),
            "revision": self.revision,
            "file_id": pf.file_id,
            "file_sha256": original.file_sha256,
            "created": self.created,
        }
        self.ctx.checkpoint(self._step("record"), summary)
        return Done(summary)

    # --- ACCEPT_REMOTE -------------------------------------------------------------------
    def _accept_remote(self, remote: RemoteFile, fingerprint: str) -> Done:
        """Take the Drive file's body as a new revision (14.7). Title and other meta of the remote
        file are not accepted."""
        info = read_remote(self.adapter, remote, self.post_id)
        if not info.parseable or info.parsed is None:
            raise errors.original_invalid()
        ack = posts.apply_external_document(
            self.owner,
            self.post_id,
            base_revision=self.post.revision,
            document=info.parsed.document,
            origin="ACCEPT_REMOTE",
            idempotency_key=uuid.uuid5(self.ctx.job_id, f"{self.prefix}accept_remote"),
        )
        save(
            self.pf,
            fingerprint=fingerprint,
            file_sha256=remote_sha256(self.adapter, remote),
            head_revision_id=remote.head_revision_id or "",
            remote_modified_at=remote.modified_time,
            sync_state="NOT_SYNCED",
            last_error_code="",
            review_reason="",
            review_target="",
            review_fingerprint="",
            review_local_revision=None,
        )
        return Done(
            {"accepted_remote": True, "new_revision": ack.revision, "post_id": str(self.post_id)}
        )

    # --- reviews -------------------------------------------------------------------------
    def _review_modified(self, remote: Remote, fingerprint: str) -> NeedsReview:
        options = ("KEEP_MINE", "ACCEPT_REMOTE") if remote.parseable else ("KEEP_MINE",)
        return raise_review(
            self.pf,
            self.post,
            "EXTERNAL_MODIFIED",
            "DOCUMENT",
            options,
            review_details(self.post, self.pf, self.revision, "DOCUMENT", remote, fingerprint),
            fingerprint,
        )

    def _review_deleted(
        self, target: str, state: str, remote_file: RemoteFile | None = None
    ) -> NeedsReview:
        if target == "FOLDER":
            return folder_review(self.post, self.pf, self.revision, state)
        remote = Remote(state=state, file=remote_file)
        return raise_review(
            self.pf,
            self.post,
            "EXTERNAL_DELETED",
            "DOCUMENT",
            ("KEEP_MINE",),
            review_details(self.post, self.pf, self.revision, "DOCUMENT", remote, None),
            "",
        )


def permission_review(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int | None) -> NeedsReview:
    """The Drive call was refused (403, not a quota): ask the user to check and retry."""
    pf = roots.post_file(owner_id, post_id)
    save(pf, sync_state="REVIEW_REQUIRED", review_reason="", review_target="")
    return NeedsReview(
        reason="PERMISSION_CHANGED",
        options=("RETRY",),
        message=MESSAGES[("PERMISSION_CHANGED", "DOCUMENT")],
        details={"target": "DOCUMENT", "post_id": str(post_id), "job_revision": revision},
    )


def mark_failed(post_id: uuid.UUID, owner_id: uuid.UUID, code: str) -> None:
    pf = roots.post_file(owner_id, post_id)
    save(pf, sync_state="FAILED", last_error_code=code[:64])


def start_run(ctx: JobContext, post_id: uuid.UUID) -> None:
    """Record that this job is the latest Drive job of the post (14.6)."""
    pf = roots.post_file(ctx.owner_id, post_id)
    fields: dict[str, Any] = {"last_job_id": ctx.job_id, "sync_state": "SYNCING"}
    if ctx.resolution is None:
        fields.update(
            review_reason="", review_target="", review_fingerprint="", review_local_revision=None
        )
    save(pf, **fields)


def guarded(ctx: JobContext, post_id: uuid.UUID, work: Any) -> Done | NeedsReview:
    """Run ``work`` and translate adapter failures (14.9). Records ``FAILED`` and the code before
    the job ends in failure; a 403 becomes a ``PERMISSION_CHANGED`` review."""
    try:
        result: Done | NeedsReview = work()
        return result
    except ReviewNeeded as needed:
        return needed.review
    except DriveError as exc:
        if isinstance(exc, DrivePermissionError):
            return permission_review(ctx.owner_id, post_id, ctx.request.revision)
        app = errors.to_app_error(exc, ctx.owner_id)
        _record_failure(ctx, post_id, app)
        raise app from exc
    except AppError as exc:
        _record_failure(ctx, post_id, exc)
        raise


def _record_failure(ctx: JobContext, post_id: uuid.UUID, exc: AppError) -> None:
    if not exc.retryable or ctx.attempt >= MAX_ATTEMPTS:
        mark_failed(post_id, ctx.owner_id, exc.code)

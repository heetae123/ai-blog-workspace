"""``POST_DELETE``: validator, executor and the deletion-mark listener (19.4, 19.5)."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from typing import Any

from django.db import transaction

from apps.accounts.interfaces import connection_status
from apps.ask import interfaces as ask
from apps.assets import interfaces as assets
from apps.drive import interfaces as drive
from apps.graph import interfaces as graph
from apps.jobs import clock
from apps.jobs import interfaces as jobs
from apps.jobs.errors import validation_failed
from apps.jobs.interfaces import Done, JobContext, JobEvent, JobRequestData, NeedsReview
from apps.jobs.orchestration import errors
from apps.jobs.orchestration.models import PostDeletionConfirm
from apps.jobs.orchestration.plan import token_hash
from apps.posts import interfaces as posts
from apps.publish import interfaces as publish
from shared.errors import AppError

logger = logging.getLogger("apps.jobs.orchestration")

# 19.5: why Drive cannot be reached -> the `cause` of the review details.
DRIVE_REVIEW_CAUSES = {
    "A10_CONNECTION_NOT_CONNECTED": "NOT_CONNECTED",
    "A10_CONNECTION_REAUTH_REQUIRED": "REAUTH_REQUIRED",
    "A05_DRIVE_PERMISSION_DENIED": "PERMISSION_DENIED",
    "A05_DRIVE_ACCOUNT_MISMATCH": "ACCOUNT_MISMATCH",
    "A05_DRIVE_FOLDER_UNAVAILABLE": "FOLDER_UNAVAILABLE",
}
_CAUSE_TEXT = {
    "NOT_CONNECTED": "Google Drive 연결이 끊겨 있습니다.",
    "REAUTH_REQUIRED": "Google Drive 연결이 만료되어 다시 연결해야 합니다.",
    "PERMISSION_DENIED": "Google Drive가 접근 권한을 거부했습니다.",
    "ACCOUNT_MISMATCH": "연결된 Google 계정이 원본 폴더를 만든 계정과 다릅니다.",
    "FOLDER_UNAVAILABLE": "Drive의 원본 폴더를 사용할 수 없습니다.",
}


def concurrency_key(request: JobRequestData) -> str | None:
    return f"post:{request.post_id}:drive" if request.post_id else None


# --- validator (19.4, inside the intake transaction, no external call) -------------------------


def validate_post_delete(request: JobRequestData, owner_id: uuid.UUID) -> None:
    fields: dict[str, list[str]] = {}
    if request.post_id is None:
        fields["post_id"] = ["필수입니다."]
    if request.revision is None:
        fields["revision"] = ["필수입니다."]
    if not request.confirm_token:
        fields["confirm_token"] = ["삭제 계획에서 받은 확인 값이 필요합니다."]
    foreign = {
        "asset_id": request.asset_id,
        "content_hash": request.content_hash,
        "destination_id": request.destination_id,
        "approved_preview_hash": request.approved_preview_hash,
        "approved_asset_ids": request.approved_asset_ids,
        "approved_paths": request.approved_paths,
    }
    for name, value in foreign.items():
        if value:
            fields[name] = ["POST_DELETE에서는 사용할 수 없습니다."]
    if fields:
        raise validation_failed(fields)
    assert request.post_id is not None and request.revision is not None
    assert request.confirm_token is not None

    post = posts.authorized_post(owner_id, request.post_id, allow_trashed=True)  # 404
    if not post.trashed:
        raise errors.post_not_trashed()
    if request.revision != post.revision:
        raise errors.revision_conflict(post.revision, request.revision)
    for kind, reason in (("GITHUB_PUBLISH", "PUBLISH_ACTIVE"), ("POST_DELETE", "DELETE_ACTIVE")):
        active = jobs.list_active_jobs(owner_id, post_id=post.id, kinds=[kind])  # type: ignore[list-item]
        if active:
            raise errors.delete_blocked(reason, active[0].id)
    now = clock.now()
    consumed = PostDeletionConfirm.objects.filter(
        owner_id=owner_id,
        post_id=post.id,
        revision=post.revision,
        token_hash=token_hash(request.confirm_token),
        used_at__isnull=True,
        expires_at__gt=now,
    ).update(used_at=now)
    if consumed != 1:
        raise errors.delete_confirm_invalid()


# --- executor (19.5) -----------------------------------------------------------------------------


def _drive_review(
    owner_id: uuid.UUID, post_id: uuid.UUID, exc: AppError, version_count: int
) -> NeedsReview:
    cause = DRIVE_REVIEW_CAUSES[exc.code]
    summary = posts.authorized_post(owner_id, post_id, allow_trashed=True)
    label = connection_status(owner_id, "GOOGLE_DRIVE").account_label
    return NeedsReview(
        reason="PERMISSION_CHANGED",
        options=("RETRY", "ACCEPT_REMOTE"),
        message=(
            f"{_CAUSE_TEXT[cause]} Drive에 있는 이 글의 파일을 휴지통으로 옮기지 못했습니다. "
            "다시 연결한 뒤 이어서 삭제하거나, Drive의 파일은 그대로 두고 앱에서만 삭제를 "
            "끝낼 수 있습니다. Drive에 남긴 파일은 앱이 다시 찾지 못합니다."
        ),
        details={
            "target": "DRIVE_FILES",
            "post_id": str(post_id),
            "local_title": summary.title,
            "cause": cause,
            "version_count": version_count,
            "account_label": label,
        },
    )


def _step_drive_trash(ctx: JobContext, post_id: uuid.UUID) -> dict[str, Any] | NeedsReview:
    done = ctx.completed("drive_trash")
    if done is not None:
        return dict(done)
    ctx.set_step("drive_trash")
    owner_id = ctx.owner_id
    files = drive.post_drive_files(owner_id, post_id)
    versions = files.version_count
    if files.present and ctx.resolution is not None and ctx.resolution.decision == "ACCEPT_REMOTE":
        drive.forget_post_files(owner_id=owner_id, post_id=post_id)
        outcome = "LEFT_IN_DRIVE"
    elif not files.present:
        outcome = "NONE"
    else:
        try:
            drive.trash_post_files(owner_id=owner_id, post_id=post_id)
        except AppError as exc:
            if exc.code in DRIVE_REVIEW_CAUSES:
                return _drive_review(owner_id, post_id, exc, versions)
            raise
        outcome = "TRASHED"
    result: dict[str, Any] = {"drive": outcome, "versions": versions}
    ctx.checkpoint("drive_trash", result)
    return result


def _step_purge_local(ctx: JobContext, post_id: uuid.UUID) -> dict[str, Any]:
    done = ctx.completed("purge_local")
    if done is not None:
        return dict(done)
    ctx.set_step("purge_local")
    owner_id = ctx.owner_id
    with transaction.atomic():  # one DB transaction; the checkpoint joins it (savepoint)
        usage = assets.post_usage_summary(owner_id, post_id)
        previews = publish.purge_post_previews(owner_id, post_id)
        assets.release_post_usage(owner_id, post_id)
        relations = graph.delete_post_relations(owner_id, post_id)
        ask.forget_post(owner_id, post_id)
        posts.purge_post(owner_id, post_id, job_id=ctx.job_id)
        result: dict[str, Any] = {
            "previews_deleted": previews,
            "asset_usages_released": usage.asset_usages,
            "reference_links_released": usage.reference_links,
            "relations_deleted": relations,
        }
        ctx.checkpoint("purge_local", result)
    return result


def handle_post_delete(ctx: JobContext) -> Done | NeedsReview:
    assert ctx.request.post_id is not None and ctx.request.revision is not None
    post_id, revision, owner_id = ctx.request.post_id, ctx.request.revision, ctx.owner_id

    # 1 mark: every run, never skipped.
    ctx.set_step("mark")
    marked = posts.begin_post_purge(owner_id, post_id, revision=revision, job_id=ctx.job_id)
    if marked == "NOT_TRASHED":
        raise errors.post_not_trashed()
    if marked == "REVISION_CHANGED":
        current = posts.authorized_post(owner_id, post_id).revision
        raise errors.revision_conflict(current, revision)
    ctx.checkpoint("mark", {"result": marked})

    drive_result: Mapping[str, Any] = ctx.completed("drive_trash") or {
        "drive": "NONE",
        "versions": 0,
    }
    local_result: Mapping[str, Any] = ctx.completed("purge_local") or {}
    if marked == "MARKED":
        # 2 precheck: a publish that appeared since intake blocks the delete.
        ctx.set_step("precheck")
        active = jobs.list_active_jobs(owner_id, post_id=post_id, kinds=["GITHUB_PUBLISH"])
        if active:
            raise errors.delete_blocked("PUBLISH_ACTIVE", active[0].id)
        ctx.check_cancelled()
        ctx.checkpoint("precheck", {})

        # 3 commit_point: from here on no cancel is seen and the mark is never withdrawn.
        if ctx.completed("commit_point") is None:
            ctx.checkpoint("commit_point", {"at": clock.now().isoformat()})

        # 4 drive_trash
        outcome = _step_drive_trash(ctx, post_id)
        if isinstance(outcome, NeedsReview):
            return outcome
        drive_result = outcome

        # 5 purge_local
        local_result = _step_purge_local(ctx, post_id)

    # 6 finalize
    if ctx.completed("finalize") is None:
        ctx.set_step("finalize")
        PostDeletionConfirm.objects.filter(owner_id=owner_id, post_id=post_id).delete()
        ctx.checkpoint("finalize", {})

    kept = len(publish.post_publications(owner_id, post_id))
    return Done(
        {
            "post_id": str(post_id),
            "drive": drive_result.get("drive", "NONE"),
            "versions_trashed": drive_result.get("versions", 0)
            if drive_result.get("drive") == "TRASHED"
            else 0,
            "previews_deleted": local_result.get("previews_deleted", 0),
            "asset_usages_released": local_result.get("asset_usages_released", 0),
            "reference_links_released": local_result.get("reference_links_released", 0),
            "relations_deleted": local_result.get("relations_deleted", 0),
            "publications_kept": kept,
        }
    )


# --- listener (19.5: before the commit point the mark is withdrawn) -------------------------------


def on_job_event(event: JobEvent) -> None:
    if event.kind != "POST_DELETE" or event.post_id is None:
        return
    if event.to_state not in ("FAILED", "CANCELLED"):
        return
    if "commit_point" in event.completed_steps:
        return  # past the commit point: the mark stays so the delete can be finished
    posts.cancel_post_purge(event.owner_id, event.post_id, job_id=event.job_id)

"""A09 job listener (MODULE_CONTRACTS 19.7, 20.3, 20.6): one log row and at most one
notification per transition, written in the transition's own transaction."""

from __future__ import annotations

import logging

from apps.adminops import notifications, records
from apps.jobs.interfaces import JobEvent, get_job

KIND_LABEL = {
    "DRIVE_SYNC": "Drive 저장",
    "ASSET_UPLOAD": "자료 업로드",
    "GITHUB_PUBLISH": "GitHub 발행",
    "GITHUB_UNPUBLISH": "GitHub 발행물 삭제",
    "VERSION_PRESERVE": "버전 보존",
    "VERSION_RESTORE": "버전 복원",
    "POST_DELETE": "글 영구 삭제",
}
STATE_LABEL = {
    "FAILED": "실패",
    "REVIEW_REQUIRED": "확인 필요",
    "SUCCESS": "완료",
    "CANCELLED": "취소됨",
}
_LOGGED = {
    "FAILED": logging.ERROR,
    "REVIEW_REQUIRED": logging.WARNING,
    "SUCCESS": logging.INFO,
    "CANCELLED": logging.INFO,
}
_DONE_KINDS = frozenset({"GITHUB_PUBLISH", "GITHUB_UNPUBLISH", "VERSION_RESTORE", "POST_DELETE"})
SUPERSEDED = "A09_SUPERSEDED"


def on_job_event(event: JobEvent) -> None:
    level = _LOGGED.get(event.to_state)
    if level is None:
        return
    label = KIND_LABEL.get(event.kind, "알 수 없는 종류")
    records.write_event(
        module="a09",
        action=f"job.{event.to_state.lower()}",
        message=f"{label} 작업: {STATE_LABEL[event.to_state]}",
        level=level,
        job_id=event.job_id,
        trace_id=event.trace_id,
        error_code=event.error_code,
        details={
            "kind": event.kind,
            "state": event.to_state,
            "attempt": event.attempt,
            "review_reason": event.review_reason,
        },
        process="worker",
    )
    target = f"/jobs/{event.job_id}"
    if event.to_state == "FAILED" and event.error_code != SUPERSEDED:
        view = get_job(event.job_id, actor_id=event.owner_id)
        message = str((view.error or {}).get("message") or "작업이 실패했습니다.")
        if (event.error_code or "").startswith("A10_CONNECTION_"):
            target = "/settings/connections"
        notifications.create(
            event.owner_id,
            kind="JOB_FAILED",
            severity="ERROR",
            title=f"{label} 실패",
            body=message,
            target=target,
            job_id=event.job_id,
        )
    elif event.to_state == "REVIEW_REQUIRED":
        view = get_job(event.job_id, actor_id=event.owner_id)
        message = str((view.review or {}).get("message") or "확인이 필요한 작업이 있습니다.")
        notifications.create(
            event.owner_id,
            kind="JOB_REVIEW",
            severity="WARNING",
            title=f"{label} 확인 필요",
            body=message,
            target=target,
            job_id=event.job_id,
        )
    elif event.to_state == "SUCCESS" and event.kind in _DONE_KINDS:
        notifications.create(
            event.owner_id,
            kind="JOB_DONE",
            severity="INFO",
            title=f"{label} 완료",
            body=f"{label} 작업이 끝났습니다.",
            target=target,
            job_id=event.job_id,
        )

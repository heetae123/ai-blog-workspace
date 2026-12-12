"""Job listener: keeps ``Publication`` in step with the job and cleans previews (17.4, 17.7).

Runs inside the job's state transition (A09 19.7): DB writes only, no external call.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from apps.jobs.interfaces import JobEvent
from apps.publish import records
from apps.publish.models import Publication, PublishPreview
from apps.publish.previews import release_job_preview

logger = logging.getLogger("apps.publish")

KINDS = ("GITHUB_PUBLISH", "GITHUB_UNPUBLISH")


def on_job_event(event: JobEvent) -> None:
    if event.kind not in KINDS or event.post_id is None or not event.destination_id:
        return
    try:
        destination_id = uuid.UUID(event.destination_id)
    except ValueError:
        return
    pub = (
        Publication.objects.select_for_update()
        .select_related("destination")
        .filter(owner_id=event.owner_id, post_id=event.post_id, destination_id=destination_id)
        .first()
    )
    if pub is None:
        return
    to = event.to_state
    if event.from_state is None:  # the job was just filed
        records.save(pub, last_job_id=event.job_id)
        if event.kind == "GITHUB_PUBLISH" and pub.pending_preview_id:
            PublishPreview.objects.filter(pk=pub.pending_preview_id).update(job_id=event.job_id)
        return
    if pub.last_job_id != event.job_id:
        # A superseded job (retried after a newer request took over the record) only leaves its
        # history event; it must not flip the record the newer job owns.
        if to == "FAILED":
            records.add_event(
                pub,
                "FAILED",
                job_id=event.job_id,
                error_code=event.error_code,
                operation="PUBLISH" if event.kind == "GITHUB_PUBLISH" else "UNPUBLISH",
            )
        return
    if to in ("PENDING", "RUNNING", "RETRYING"):
        if pub.state in ("FAILED", "REVIEW_REQUIRED"):
            records.save(pub, state="PUBLISHING")
    elif to == "REVIEW_REQUIRED":
        records.save(pub, state="REVIEW_REQUIRED")
    elif to == "FAILED":
        records.save(pub, state="FAILED")
        records.add_event(
            pub,
            "FAILED",
            job_id=event.job_id,
            error_code=event.error_code,
            operation="PUBLISH" if event.kind == "GITHUB_PUBLISH" else "UNPUBLISH",
        )
    elif to == "CANCELLED":
        _cancelled(pub, event)
    elif to == "SUCCESS":
        release_job_preview(event.job_id)


def _cancelled(pub: Publication, event: JobEvent) -> None:
    operation = "PUBLISH" if event.kind == "GITHUB_PUBLISH" else "UNPUBLISH"
    records.add_event(pub, "CANCELLED", job_id=event.job_id, operation=operation)
    release_job_preview(event.job_id)
    if pub.state not in ("PUBLISHING", "REVIEW_REQUIRED", "FAILED"):
        return  # a finished record is not rolled back
    restored: dict[str, Any] = {
        "state": pub.prev_state or "NOT_PUBLISHED",
        "operation": pub.prev_operation or None,
        "pending_preview_id": None,
        "review_remote_blob": "",
    }
    records.save(pub, **restored)

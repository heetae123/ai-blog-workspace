"""Server-side Drive sync scheduling (13.5): `enqueue_due_syncs` and the scheduler loop."""

from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import datetime, timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import F, Q
from django.db.models.functions import Coalesce
from django.utils import timezone

from apps.accounts.interfaces import connection_status
from apps.jobs import interfaces as jobs
from apps.posts import idempotency
from apps.posts.models import Post
from shared.errors import AppError

logger = logging.getLogger("apps.posts")

BATCH = 200


def _setting(name: str, default: int) -> int:
    return int(getattr(settings, name, default))


def delay_seconds() -> int:
    return _setting("AIBW_SYNC_DELAY_SECONDS", 60)


def retry_seconds() -> int:
    return _setting("AIBW_SYNC_RETRY_SECONDS", 600)


def auto_attempts() -> int:
    return _setting("AIBW_SYNC_AUTO_ATTEMPTS", 3)


def tick_seconds() -> int:
    return _setting("AIBW_SYNC_TICK_SECONDS", 5)


def _due(now: datetime) -> Q:
    first = (
        Q(sync_enqueued_revision__isnull=True) | Q(sync_enqueued_revision__lt=F("revision"))
    ) & Q(sync_dirty_since__lte=now - timedelta(seconds=delay_seconds()))
    again = Q(
        sync_enqueued_revision=F("revision"),
        sync_enqueued_at__lte=now - timedelta(seconds=retry_seconds()),
        sync_auto_attempts__lt=auto_attempts(),
    )
    return first | again


def _candidates(now: datetime) -> list[uuid.UUID]:
    rows = (
        Post.objects.annotate(done=Coalesce("synced_revision", 0))
        .filter(revision__gte=1, revision__gt=F("done"), purge_job_id__isnull=True)
        .filter(_due(now))
        .order_by("sync_dirty_since", "id")
        .values_list("id", flat=True)[:BATCH]
    )
    return list(rows)


def enqueue_due_syncs(now: datetime | None = None) -> int:
    """Enqueue DRIVE_SYNC for every post whose unsynced change is due; returns the job count."""
    moment = now or timezone.now()
    if jobs.get_registration("DRIVE_SYNC") is None:
        return 0  # no executor yet (A05 not loaded): do not enqueue, try again next tick
    connected: dict[uuid.UUID, bool] = {}
    enqueued = 0
    for post_id in _candidates(moment):
        try:
            with transaction.atomic():
                post = (
                    Post.objects.select_for_update()
                    .annotate(done=Coalesce("synced_revision", 0))
                    .filter(id=post_id, revision__gt=F("done"), purge_job_id__isnull=True)
                    .filter(_due(moment))
                    .first()
                )
                if post is None:
                    continue
                if post.owner_id not in connected:
                    connected[post.owner_id] = (
                        connection_status(post.owner_id, "GOOGLE_DRIVE").status == "CONNECTED"
                    )
                if not connected[post.owner_id]:
                    continue
                retry = post.sync_enqueued_revision == post.revision
                jobs.enqueue(
                    jobs.JobRequestData(
                        kind="DRIVE_SYNC",
                        idempotency_key=uuid.uuid4(),
                        post_id=post.id,
                        revision=post.revision,
                        content_hash=post.content_hash,
                    ),
                    owner_id=post.owner_id,
                    origin="internal",
                    dedupe_key=f"DRIVE_SYNC:{post.id}:{post.revision}",
                )
                if retry:
                    Post.objects.filter(id=post.id).update(
                        sync_auto_attempts=F("sync_auto_attempts") + 1
                    )
                enqueued += 1
        except AppError as exc:
            logger.warning(
                "drive sync not enqueued",
                extra={"action": "a03_enqueue_sync", "error_code": exc.code},
            )
    return enqueued


def run_scheduler(*, once: bool = False, stop: threading.Event | None = None) -> int:
    """Loop of `manage.py run_sync_scheduler`. Returns the number of jobs enqueued."""
    halt = stop or threading.Event()
    total = 0
    last_purge = 0.0
    while True:
        total += enqueue_due_syncs()
        if time.monotonic() - last_purge > 3600:
            idempotency.purge_expired()
            last_purge = time.monotonic()
        if once or halt.wait(tick_seconds()):
            return total

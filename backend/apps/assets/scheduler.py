"""``ASSET_UPLOAD`` scheduling (MODULE_CONTRACTS 15.3, 19.7): ``enqueue_due_uploads`` and the loop
behind ``manage.py run_asset_scheduler``."""

from __future__ import annotations

import logging
import os
import socket
import threading
import time
import uuid
from datetime import datetime, timedelta

from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.assets import conf, uploads
from apps.assets.models import Asset
from apps.jobs import interfaces as jobs
from shared.errors import AppError

logger = logging.getLogger("apps.assets")

BATCH = 200
ACTIVE = ("PENDING", "RUNNING", "RETRYING", "REVIEW_REQUIRED")
BEAT_SECONDS = 15
RECHECK_SECONDS = 60


def _job_active(asset: Asset) -> bool:
    if asset.job_id is None:
        return False
    try:
        return jobs.get_job(asset.job_id, actor_id=asset.owner_id).state in ACTIVE
    except AppError:
        return False


def enqueue_due_uploads(now: datetime) -> int:
    """File an upload job for every due asset; returns the number of new jobs."""
    if jobs.get_registration("ASSET_UPLOAD") is None:
        return 0  # no executor yet: try again next tick
    retry_cutoff = now - timedelta(seconds=conf.retry_after_seconds())
    recheck_cutoff = now - timedelta(seconds=RECHECK_SECONDS)
    due = Asset.objects.filter(trashed=False).filter(
        _pending(recheck_cutoff) | _failed(retry_cutoff)
    )
    connected: dict[uuid.UUID, bool] = {}
    count = 0
    for asset_id in list(due.order_by("created_at").values_list("id", flat=True)[:BATCH]):
        try:
            with transaction.atomic():
                asset = Asset.objects.select_for_update().filter(id=asset_id).first()
                if asset is None or asset.trashed or asset.state == "READY":
                    continue
                if asset.owner_id not in connected:
                    connected[asset.owner_id] = uploads.drive_connected(asset.owner_id)
                if not connected[asset.owner_id]:
                    continue
                if asset.state in ("PENDING",) and _job_active(asset):
                    continue
                if asset.state == "REVIEW_REQUIRED":
                    continue
                failed = asset.state == "FAILED"
                if failed and (
                    asset.upload_auto_attempts >= conf.auto_attempts()
                    or (asset.upload_enqueued_at and asset.upload_enqueued_at > retry_cutoff)
                ):
                    continue
                created = uploads.enqueue_upload(asset.owner_id, asset.id)
                if failed:
                    Asset.objects.filter(pk=asset.id).update(
                        upload_auto_attempts=F("upload_auto_attempts") + 1
                    )
                count += int(created)
        except AppError:
            logger.warning("asset_upload_enqueue_failed", extra={"asset_id": str(asset_id)})
    return count


def _pending(recheck_cutoff: datetime) -> Q:
    return Q(state="PENDING") & (
        Q(job_id__isnull=True)
        | Q(upload_enqueued_at__isnull=True)
        | Q(upload_enqueued_at__lte=recheck_cutoff)
    )


def _failed(retry_cutoff: datetime) -> Q:
    return Q(state="FAILED", upload_enqueued_at__lte=retry_cutoff) & Q(
        upload_auto_attempts__lt=conf.auto_attempts()
    )


def beat() -> None:
    """Heartbeat for A11 health (19.7) through A09's ``beat``."""
    try:
        jobs.beat("asset_scheduler", f"{socket.gethostname()}:{os.getpid()}")
    except Exception:  # noqa: BLE001 - a heartbeat must never stop the scheduler
        logger.warning("asset_scheduler_beat_failed")


def run_scheduler(*, once: bool = False, stop: threading.Event | None = None) -> int:
    """Loop of ``manage.py run_asset_scheduler``. Returns the number of jobs enqueued."""
    halt = stop or threading.Event()
    total = 0
    last_beat = float("-inf")
    while True:
        deadline = time.monotonic() + conf.tick_seconds()
        if time.monotonic() - last_beat >= BEAT_SECONDS:
            beat()
            last_beat = time.monotonic()
        total += enqueue_due_uploads(timezone.now())
        if once:
            return total
        while (remaining := deadline - time.monotonic()) > 0:
            if halt.wait(min(BEAT_SECONDS, remaining)):
                return total
            if time.monotonic() - last_beat >= BEAT_SECONDS:
                beat()
                last_beat = time.monotonic()
        if halt.is_set():
            return total

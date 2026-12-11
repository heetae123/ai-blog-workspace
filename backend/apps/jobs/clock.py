"""Injectable clock so tests can move time (lease expiry, backoff, retention)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from django.utils import timezone

_now: Callable[[], datetime] = timezone.now


def now() -> datetime:
    return _now()


def set_clock(fn: Callable[[], datetime] | None) -> None:
    """Replace the clock; ``None`` restores the real one."""
    global _now
    _now = fn or timezone.now

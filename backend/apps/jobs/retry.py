"""Retry policy (MODULE_CONTRACTS 10.4): exponential backoff with jitter."""

from __future__ import annotations

import random
from collections.abc import Callable, Mapping
from typing import Any

from apps.jobs.interfaces import JsonValue

MAX_RETRY_AFTER_SECONDS = 3600
JITTER_RATIO = 0.25

# Returns a float in [0, 1). Tests replace it to make the schedule deterministic.
jitter_source: Callable[[], float] = random.random


def backoff_seconds(attempt: int) -> float:
    """Wait before the retry after failed ``attempt`` (1-based): 2, 4, 8, 16 s plus 0~25% jitter."""
    base = 2 ** max(attempt, 1)
    return float(base) * (1.0 + JITTER_RATIO * jitter_source())


def retry_after_seconds(details: Mapping[str, JsonValue] | None) -> float:
    """``details.retry_after_seconds`` of an error, capped at 3600; 0 when absent or invalid."""
    if not details:
        return 0.0
    value: Any = details.get("retry_after_seconds")
    if isinstance(value, bool) or not isinstance(value, int | float) or value <= 0:
        return 0.0
    return float(min(value, MAX_RETRY_AFTER_SECONDS))


def retry_delay(attempt: int, details: Mapping[str, JsonValue] | None = None) -> float:
    """Delay before the next automatic attempt; a larger ``retry_after_seconds`` wins."""
    return max(backoff_seconds(attempt), retry_after_seconds(details))

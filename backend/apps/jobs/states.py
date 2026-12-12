"""Job state machine (MODULE_CONTRACTS 10.3): the only allowed transitions."""

from __future__ import annotations

from apps.jobs.errors import invalid_state

PENDING = "PENDING"
RUNNING = "RUNNING"
SUCCESS = "SUCCESS"
FAILED = "FAILED"
RETRYING = "RETRYING"
CANCELLED = "CANCELLED"
REVIEW_REQUIRED = "REVIEW_REQUIRED"

ALL_STATES = (PENDING, RUNNING, SUCCESS, FAILED, RETRYING, CANCELLED, REVIEW_REQUIRED)
# Active jobs hold their concurrency key (FAILED does not).
ACTIVE_STATES = (PENDING, RUNNING, RETRYING, REVIEW_REQUIRED)
TERMINAL_STATES = (SUCCESS, FAILED, CANCELLED)

TRANSITIONS: dict[str, frozenset[str]] = {
    PENDING: frozenset({RUNNING, CANCELLED}),
    RUNNING: frozenset({SUCCESS, RETRYING, FAILED, REVIEW_REQUIRED, CANCELLED}),
    RETRYING: frozenset({RUNNING, CANCELLED}),
    FAILED: frozenset({PENDING}),
    REVIEW_REQUIRED: frozenset({PENDING, CANCELLED}),
    SUCCESS: frozenset(),
    CANCELLED: frozenset(),
}

_ACTIONS: dict[str, tuple[str, ...]] = {
    PENDING: ("CANCEL",),
    RUNNING: ("CANCEL",),
    RETRYING: ("CANCEL",),
    FAILED: ("RETRY",),
    REVIEW_REQUIRED: ("RESOLVE", "CANCEL"),
    SUCCESS: (),
    CANCELLED: (),
}


def allowed_actions(state: str) -> list[str]:
    return list(_ACTIONS.get(state, ()))


def is_allowed(current: str, target: str) -> bool:
    return target in TRANSITIONS.get(current, frozenset())


def check_transition(current: str, target: str) -> None:
    """Raise A09_INVALID_STATE for a transition outside the table."""
    if not is_allowed(current, target):
        raise invalid_state(current)

"""Job registration of ``GITHUB_PUBLISH`` and ``GITHUB_UNPUBLISH`` (17.6)."""

from __future__ import annotations

from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import JobHandler, JobKind, ValidateFn
from apps.publish.executor import (
    MAX_ATTEMPTS,
    concurrency_key,
    handle_github_publish,
    handle_github_unpublish,
)
from apps.publish.intake import validate_github_publish, validate_github_unpublish


def register_handlers() -> None:
    """Register both executors (idempotent for repeated ``ready()`` and for tests)."""
    specs: list[tuple[JobKind, JobHandler, ValidateFn]] = [
        ("GITHUB_PUBLISH", handle_github_publish, validate_github_publish),
        ("GITHUB_UNPUBLISH", handle_github_unpublish, validate_github_unpublish),
    ]
    for kind, handler, validate in specs:
        if jobs.get_registration(kind) is not None:
            continue
        jobs.register_handler(
            kind,
            handler,
            validate=validate,
            concurrency_key=concurrency_key,
            client_requestable=True,
            supersede_pending=False,
            max_attempts=MAX_ATTEMPTS,
        )

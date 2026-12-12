"""The two registrations of A09-Orchestration (19.1): the ``POST_DELETE`` executor and the job
listener that withdraws the deletion mark of a delete that ended before its commit point."""

from __future__ import annotations

from apps.jobs import interfaces as jobs
from apps.jobs.orchestration import models  # noqa: F401  (registers the table with the app)
from apps.jobs.orchestration.post_delete import (
    concurrency_key,
    handle_post_delete,
    on_job_event,
    validate_post_delete,
)


def register() -> None:
    """Idempotent: ``ready()`` may run more than once in tests."""
    if jobs.get_registration("POST_DELETE") is None:
        jobs.register_handler(
            "POST_DELETE",
            handle_post_delete,
            validate=validate_post_delete,
            concurrency_key=concurrency_key,
            client_requestable=True,
            supersede_pending=False,
            max_attempts=5,
        )
    jobs.register_job_listener(on_job_event)

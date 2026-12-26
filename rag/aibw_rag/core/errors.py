"""Error types shared by every stage."""

from __future__ import annotations


class RagError(Exception):
    """Base class for errors the lab reports to the user as a message (not a crash)."""


class ConfigError(RagError):
    """An experiment or stage configuration is invalid."""


class DataError(RagError):
    """Input data is unusable (unreadable source, eval quote not found, empty corpus, ...)."""


class ArtifactError(RagError):
    """A stage output on disk is missing or does not match its manifest."""


class StageFailed(RagError):
    """A stage raised. The failed run is kept in the registry under ``run_id``."""

    def __init__(self, stage: str, label: str, run_id: int, cause: BaseException) -> None:
        name = f"{stage}[{label}]" if label else stage
        super().__init__(f"{name} failed (run {run_id}): {type(cause).__name__}: {cause}")
        self.stage = stage
        self.label = label
        self.run_id = run_id
        self.cause = cause

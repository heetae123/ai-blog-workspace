"""Running one stage with reuse, history and failure records.

``Lab.run_stage`` is the only way a stage output comes into existence:

1. The cache key is the digest of (stage name, stage code version, settings, input keys).
2. If a complete output for that key is stored, it is reused and a ``reused`` run is recorded.
3. Otherwise the stage function writes into a temporary directory. On success the directory is
   committed and a ``succeeded`` run is recorded. On an exception nothing is committed, a
   ``failed`` run keeps the error and traceback, and ``StageFailed`` is raised. Outputs of earlier
   stages stay valid, so the next attempt repeats only the failed stage.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter
from typing import Any

from .. import __version__
from .artifacts import ArtifactRef, ArtifactStore
from .errors import StageFailed
from .hashing import digest, to_jsonable
from .registry import Registry


@dataclass
class StageContext:
    """What a stage function receives.

    ``config`` and ``inputs`` determine the output and are part of the cache key. ``params`` are
    run-time values that are not part of the key because their content is already covered by
    digests inside ``config`` (for example the corpus folder path, or the question texts).
    The function writes its files into ``out_dir`` and may put summary numbers into ``stats``.
    """

    stage: str
    label: str
    config: dict[str, Any]
    inputs: dict[str, ArtifactRef]
    params: dict[str, Any]
    out_dir: Path
    stats: dict[str, Any] = field(default_factory=dict)


StageFn = Callable[[StageContext], None]


@dataclass(frozen=True)
class StageResult:
    run_id: int
    stage: str
    label: str
    key: str
    status: str  # "succeeded" or "reused"
    artifact: ArtifactRef
    duration_ms: float
    stats: dict[str, Any]


def stage_key(
    stage: str, version: str, config: Mapping[str, Any], inputs: Mapping[str, ArtifactRef]
) -> str:
    """Cache key of one stage run: its name, code version, settings and inputs.

    Each input counts with its key AND the digest of its stored files. The key alone is not
    enough: a forced re-run replaces an output under the same key, and everything computed from
    the old files must then stop being reused.
    """
    return digest(
        {
            "stage": stage,
            "version": version,
            "config": dict(config),
            "inputs": {name: [ref.key, ref.content_digest()] for name, ref in inputs.items()},
        }
    )


class Lab:
    """A data folder: ``artifacts/`` (stage outputs) and ``lab.sqlite3`` (run history)."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        data_dir.mkdir(parents=True, exist_ok=True)
        self.store = ArtifactStore(data_dir / "artifacts")
        self.store.sweep()  # leftovers of killed runs, older than a day
        self.registry = Registry(data_dir / "lab.sqlite3")

    def close(self) -> None:
        self.registry.close()

    def find(
        self, stage: str, version: str, config: Mapping[str, Any], inputs: Mapping[str, ArtifactRef]
    ) -> ArtifactRef | None:
        """The stored output for these settings and inputs, without running anything."""
        return self.store.find(stage, stage_key(stage, version, config, inputs))

    def run_stage(
        self,
        *,
        stage: str,
        version: str,
        config: Mapping[str, Any],
        inputs: Mapping[str, ArtifactRef] | None = None,
        fn: StageFn,
        params: Mapping[str, Any] | None = None,
        experiment_id: int | None = None,
        label: str = "",
        force: bool = False,
    ) -> StageResult:
        cfg: dict[str, Any] = to_jsonable(dict(config))
        refs: dict[str, ArtifactRef] = dict(inputs or {})
        key = stage_key(stage, version, cfg, refs)
        code_version = f"{__version__}+{stage}.{version}"
        inputs_meta = {
            name: {"stage": r.stage, "key": r.key, "content": r.content_digest()}
            for name, r in refs.items()
        }

        if not force:
            existing = self.store.find(stage, key)
            if existing is not None:
                stats = existing.manifest().get("stats", {})
                run_id = self.registry.record_reused(
                    experiment_id=experiment_id,
                    stage=stage,
                    label=label,
                    key=key,
                    config=cfg,
                    inputs=inputs_meta,
                    artifact_dir=self._relative(existing.path),
                    stats=stats,
                    code_version=code_version,
                )
                return StageResult(run_id, stage, label, key, "reused", existing, 0.0, stats)

        run_id = self.registry.start_run(
            experiment_id=experiment_id,
            stage=stage,
            label=label,
            key=key,
            config=cfg,
            inputs=inputs_meta,
            code_version=code_version,
        )
        tmp = self.store.begin(stage, key)
        ctx = StageContext(stage, label, cfg, refs, dict(params or {}), tmp)
        started = perf_counter()
        try:
            fn(ctx)
            stats = to_jsonable(ctx.stats)
            ref = self.store.commit(
                tmp,
                stage,
                key,
                {
                    "label": label,
                    "config": cfg,
                    "inputs": inputs_meta,
                    "stats": stats,
                    "code_version": code_version,
                    "created_at": datetime.now(UTC).isoformat(timespec="seconds"),
                },
                replace=force,
            )
        except BaseException as exc:
            self.store.discard(tmp)
            duration = (perf_counter() - started) * 1000
            if isinstance(exc, Exception):
                self.registry.fail_run(run_id, exc, duration_ms=duration)
                raise StageFailed(stage, label, run_id, exc) from exc
            # Ctrl+C and interpreter exit: not a stage error, but the run did not finish.
            self.registry.finish_run(
                run_id, status="interrupted", artifact_dir=None, duration_ms=duration
            )
            raise
        duration = (perf_counter() - started) * 1000
        self.registry.finish_run(
            run_id,
            status="succeeded",
            artifact_dir=self._relative(ref.path),
            duration_ms=duration,
            stats=stats,
        )
        return StageResult(run_id, stage, label, key, "succeeded", ref, duration, stats)

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.data_dir).as_posix()

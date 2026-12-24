"""Stage outputs on disk, addressed by cache key.

Layout: ``<root>/<stage>/<key[:20]>/`` holds the stage's files plus ``manifest.json``. A stage
writes into a temporary directory and the directory is renamed into place only after the stage
finished and the manifest was written, so a failed or killed run never leaves something that
looks like a valid output.
"""

from __future__ import annotations

import json
import os
import shutil
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import ArtifactError
from .hashing import digest, file_sha256, to_jsonable

MANIFEST = "manifest.json"
KEY_DIR_CHARS = 20


@dataclass(frozen=True)
class ArtifactRef:
    stage: str
    key: str
    path: Path

    def file(self, name: str) -> Path:
        p = self.path / name
        if not p.is_file():
            raise ArtifactError(f"{self.stage} artifact {self.key[:12]} has no file {name!r}")
        return p

    def manifest(self) -> dict[str, Any]:
        data = json.loads((self.path / MANIFEST).read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("files"), list):
            raise ValueError(f"{self.path / MANIFEST} is not an output manifest")
        if not all(
            isinstance(f, dict)
            and isinstance(f.get("name"), str)
            and isinstance(f.get("sha256"), str)
            for f in data["files"]
        ) or not isinstance(data.get("inputs", {}), dict):
            raise ValueError(f"{self.path / MANIFEST} is not an output manifest")
        checked: dict[str, Any] = data
        return checked

    def content_digest(self) -> str:
        """Digest of the stored files (names and content hashes, from the manifest).

        Two outputs stored under the same key can differ in content: a forced re-run after a code
        change that did not bump the stage version replaces the files but keeps the key. Stages
        that read this output put this digest into their own key, so they are recomputed then.
        """
        files = self.manifest()["files"]
        return digest(sorted((f["name"], f["sha256"]) for f in files))


class ArtifactStore:
    def __init__(self, root: Path) -> None:
        self.root = root
        self._tmp_root = root / ".tmp"

    def sweep(self, older_than_s: float = 24 * 3600) -> dict[str, int]:
        """Clear what killed runs left in the working area. Call it only while no run is in
        progress: the age of a working folder says when it was created, not whether a long stage
        is still writing into it (writing into an existing file does not change the folder's
        timestamp), so a stage running for longer than ``older_than_s`` would lose its folder.

        A ``trash-*`` folder is an output that was being replaced. If its replacement never
        arrived it is the only copy and is moved back; otherwise it is deleted.
        """
        counts = {"removed": 0, "restored": 0}
        if not self._tmp_root.is_dir():
            return counts
        limit = time.time() - older_than_s
        for entry in sorted(self._tmp_root.iterdir()):
            try:
                parts = entry.name.split("-")
                if parts[0] == "trash" and len(parts) == 4:
                    final = self.root / parts[1] / parts[2]
                    if not final.exists():
                        final.parent.mkdir(parents=True, exist_ok=True)
                        os.replace(entry, final)
                        counts["restored"] += 1
                        continue
                if entry.stat().st_mtime < limit:
                    shutil.rmtree(entry, ignore_errors=True)
                    counts["removed"] += not entry.exists()
            except OSError:
                continue
        return counts

    def dir_for(self, stage: str, key: str) -> Path:
        return self.root / stage / key[:KEY_DIR_CHARS]

    def find(self, stage: str, key: str) -> ArtifactRef | None:
        """Return the stored output for ``key`` if it is complete and unchanged, else ``None``.

        File contents are hashed and compared with the manifest every time. A size check alone
        would let a file that was edited to the same length be reused as if it were intact.
        """
        path = self.dir_for(stage, key)
        if self._problems(path, key, deep=True):
            return None
        return ArtifactRef(stage, key, path)

    def verify(self, ref: ArtifactRef) -> list[str]:
        """Full check including file hashes. Empty list means the artifact is intact."""
        return self._problems(ref.path, ref.key, deep=True)

    def begin(self, stage: str, key: str) -> Path:
        tmp = self._tmp_root / f"{stage}-{key[:KEY_DIR_CHARS]}-{uuid.uuid4().hex[:8]}"
        tmp.mkdir(parents=True)
        return tmp

    def discard(self, tmp: Path) -> None:
        shutil.rmtree(tmp, ignore_errors=True)

    def commit(
        self, tmp: Path, stage: str, key: str, meta: dict[str, Any], *, replace: bool = False
    ) -> ArtifactRef:
        """Write the manifest into ``tmp`` and move it to its final place.

        ``replace=True`` overwrites a complete output that is already stored (forced re-run).
        Without it an existing complete output wins and ``tmp`` is dropped.

        An output being replaced is first renamed out of the way as a whole and deleted only after
        the new one is in place. If the old folder cannot be moved (on Windows: another program
        still has one of its files open) the commit fails and the old output is left untouched;
        deleting it file by file would stop halfway and destroy a good output.
        """
        files = sorted(p for p in tmp.rglob("*") if p.is_file())
        if not files:
            raise ArtifactError(f"{stage} produced no output files")
        manifest = {
            **to_jsonable(meta),
            "stage": stage,
            "key": key,
            "files": [
                {
                    "name": p.relative_to(tmp).as_posix(),
                    "bytes": p.stat().st_size,
                    "sha256": file_sha256(p),
                }
                for p in files
            ],
        }
        (tmp / MANIFEST).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        final = self.dir_for(stage, key)
        final.parent.mkdir(parents=True, exist_ok=True)  # before anything is moved away
        trash: Path | None = None
        if final.exists():
            if not replace and not self._problems(final, key, deep=True):
                self.discard(tmp)
                return ArtifactRef(stage, key, final)
            trash = self._tmp_root / f"trash-{stage}-{key[:KEY_DIR_CHARS]}-{uuid.uuid4().hex[:8]}"
            try:
                os.replace(final, trash)
            except OSError as exc:
                raise ArtifactError(
                    f"cannot replace the stored {stage} output {key[:12]}: {exc} "
                    "(is one of its files open in another program?)"
                ) from exc
        try:
            os.replace(tmp, final)
        except BaseException as exc:  # also Ctrl+C between the two renames
            if trash is not None and not final.exists():
                try:
                    os.replace(trash, final)  # put the old output back
                except OSError as restore:
                    raise ArtifactError(
                        f"the stored {stage} output {key[:12]} was moved to {trash} and could "
                        f"not be moved back ({restore}); 'aibw-rag clean' restores it"
                    ) from exc
            raise
        if trash is not None:
            shutil.rmtree(trash, ignore_errors=True)
        return ArtifactRef(stage, key, final)

    @staticmethod
    def _problems(path: Path, key: str, *, deep: bool) -> list[str]:
        manifest_path = path / MANIFEST
        if not manifest_path.is_file():
            return ["manifest.json is missing"]
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            return [f"manifest.json is unreadable: {exc}"]
        if not isinstance(manifest, dict) or manifest.get("key") != key:
            return ["manifest.json belongs to a different key"]
        files = manifest.get("files")
        if not isinstance(files, list) or not files:
            return ["manifest.json lists no files"]
        problems: list[str] = []
        for entry in files:
            name = entry.get("name") if isinstance(entry, dict) else None
            if not isinstance(name, str):
                problems.append("manifest.json has a malformed file entry")
                continue
            p = path / name
            if not p.is_file():
                problems.append(f"{name} is missing")
            elif p.stat().st_size != entry.get("bytes"):
                problems.append(f"{name} has a different size")
            elif deep and file_sha256(p) != entry.get("sha256"):
                problems.append(f"{name} has different content")
        return problems

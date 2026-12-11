"""Node subprocess bridge to the shared TypeScript converter (MODULE_CONTRACTS.md 9.6).

One request = one process: JSON on stdin, JSON on stdout. The parent enforces the 10 s
timeout (the process is killed), the 8 MiB stdout limit and the 4 KiB stderr log limit. The
child gets a minimal environment, so no setting or secret of this process reaches it.
"""

from __future__ import annotations

import io
import json
import logging
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, cast

from django.conf import settings

from shared.errors import AppError, ErrorCode

logger = logging.getLogger("apps.converter")

PROTOCOL = 1
TIMEOUT_SECONDS = 10.0
MAX_STDOUT_BYTES = 8 * 1024 * 1024
MAX_STDERR_LOG_BYTES = 4 * 1024
MAX_REQUEST_BYTES = 4 * 1024 * 1024
NODE_FLAGS = ("--max-old-space-size=256",)

_PASSTHROUGH_ENV = ("PATH", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME")

# Korean user-facing messages (MODULE_CONTRACTS.md 6: message is a Korean sentence).
_MESSAGES = {
    "A04_DOCUMENT_INVALID": "문서가 허용된 노드·서식 규칙을 벗어났습니다.",
    "A04_INPUT_TOO_LARGE": "문서가 너무 크거나 너무 깊게 중첩되어 변환할 수 없습니다.",
    "A04_CONVERTER_TIMEOUT": "변환이 10초를 넘어 중단했습니다. 문서를 나누어 다시 시도해 주세요.",
    "A04_CONVERTER_UNAVAILABLE": "문서 변환기를 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.",
    "A04_CONVERTER_FAILED": "문서 변환 중 오류가 발생했습니다.",
}

_version_cache: dict[tuple[str, str, float], str] = {}
_version_lock = threading.Lock()


def _error(
    code: str, http_status: int, retryable: bool, details: dict[str, Any] | None = None
) -> AppError:
    return AppError(code, http_status, _MESSAGES[code], retryable, details)


def unavailable(reason: str) -> AppError:
    logger.error(
        "converter_unavailable: %s",
        reason,
        extra={"action": "convert", "error_code": "A04_CONVERTER_UNAVAILABLE"},
    )
    return _error("A04_CONVERTER_UNAVAILABLE", 503, True)


def failed(reason: str, stderr: bytes = b"") -> AppError:
    tail = stderr[:MAX_STDERR_LOG_BYTES].decode("utf-8", "replace")
    logger.error(
        "converter_failed: %s stderr=%r",
        reason,
        tail,
        extra={"action": "convert", "error_code": "A04_CONVERTER_FAILED"},
    )
    return _error("A04_CONVERTER_FAILED", 500, False)


def too_large(limit: int, actual: int, what: str) -> AppError:
    return _error(
        "A04_INPUT_TOO_LARGE", 413, False, {"what": what, "limit": limit, "actual": actual}
    )


def _child_env() -> dict[str, str]:
    return {k: os.environ[k] for k in _PASSTHROUGH_ENV if k in os.environ}


def _encode(message: dict[str, Any]) -> bytes:
    try:
        return json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    except UnicodeEncodeError:  # lone surrogates cannot be UTF-8: fall back to \u escapes
        return json.dumps(message, ensure_ascii=True, separators=(",", ":")).encode("ascii")


def _run(argv: list[str], payload: bytes, timeout: float) -> tuple[int, bytes, bytes]:
    try:
        proc = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=_child_env(),
            close_fds=True,
        )
    except OSError as exc:
        raise unavailable(f"cannot start {argv[0]!r}: {type(exc).__name__}") from exc

    stdout = bytearray()
    stderr = bytearray()
    overflow = threading.Event()

    def feed() -> None:
        try:
            assert proc.stdin is not None
            proc.stdin.write(payload)
        except OSError:
            pass  # the child exited early; its exit code tells the story
        finally:
            try:
                assert proc.stdin is not None
                proc.stdin.close()
            except OSError:
                pass

    def drain_stdout() -> None:
        reader = cast(io.BufferedReader, proc.stdout)
        while chunk := reader.read1(65536):
            stdout.extend(chunk)
            if len(stdout) > MAX_STDOUT_BYTES:
                overflow.set()
                proc.kill()
                return

    def drain_stderr() -> None:
        reader = cast(io.BufferedReader, proc.stderr)
        while chunk := reader.read1(8192):
            room = MAX_STDERR_LOG_BYTES - len(stderr)
            if room > 0:
                stderr.extend(chunk[:room])

    threads = [threading.Thread(target=t, daemon=True) for t in (feed, drain_stdout, drain_stderr)]
    for t in threads:
        t.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        for t in threads:
            t.join(2)
        logger.error(
            "converter_timeout after %.1fs",
            timeout,
            extra={"action": "convert", "error_code": "A04_CONVERTER_TIMEOUT"},
        )
        raise _error("A04_CONVERTER_TIMEOUT", 504, True) from None
    for t in threads:
        t.join(5)
    for stream in (proc.stdin, proc.stdout, proc.stderr):
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass
    if overflow.is_set():
        raise failed("stdout exceeds the 8 MiB limit")
    return int(proc.returncode), bytes(stdout), bytes(stderr)


def _paths() -> tuple[str, str]:
    node = str(getattr(settings, "AIBW_NODE_BIN", "node"))
    cli = str(getattr(settings, "AIBW_CONVERTER_CLI", ""))
    return node, cli


def call(
    op: str, request: dict[str, Any] | None = None, *, timeout: float | None = None
) -> dict[str, Any]:
    """Run one CLI operation and return its `result` object; raises AppError (A04_* / common)."""
    node, cli = _paths()
    if not cli or not Path(cli).is_file():
        raise unavailable(f"converter CLI not found: {cli!r}")
    payload = _encode(
        {"protocol": PROTOCOL, "op": op, "request": request if request is not None else {}}
    )
    if len(payload) > MAX_REQUEST_BYTES + 1024:
        raise too_large(MAX_REQUEST_BYTES, len(payload), "request_bytes")

    started = time.monotonic()
    code, out, err = _run(
        [node, *NODE_FLAGS, cli], payload, TIMEOUT_SECONDS if timeout is None else timeout
    )
    elapsed_ms = int((time.monotonic() - started) * 1000)
    if code != 0:
        raise failed(f"exit code {code}", err)
    try:
        body = json.loads(out)
    except ValueError as exc:
        raise failed("stdout is not JSON", err) from exc
    if (
        not isinstance(body, dict)
        or body.get("protocol") != PROTOCOL
        or not isinstance(body.get("ok"), bool)
    ):
        raise failed("unexpected response envelope", err)
    logger.info(
        "converter_call op=%s ok=%s",
        op,
        body["ok"],
        extra={"action": f"convert_{op}", "duration_ms": elapsed_ms},
    )
    if body["ok"]:
        result = body.get("result")
        if not isinstance(result, dict):
            raise failed("missing result", err)
        return result
    raise _map_cli_error(body.get("error"), err)


def _map_cli_error(error: Any, stderr: bytes) -> AppError:
    if not isinstance(error, dict) or not isinstance(error.get("code"), str):
        return failed("malformed error object", stderr)
    code = error["code"]
    details = error.get("details") if isinstance(error.get("details"), dict) else None
    if code == "A04_DOCUMENT_INVALID":
        violations = (details or {}).get("violations", [])
        return _error("A04_DOCUMENT_INVALID", 422, False, {"violations": violations})
    if code == "A04_INPUT_TOO_LARGE":
        d = details or {}
        return too_large(
            int(d.get("limit", 0)), int(d.get("actual", 0)), str(d.get("what", "input"))
        )
    if code == "VALIDATION_FAILED":
        fields = (details or {}).get("fields", {})
        return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": fields})
    return failed(f"unexpected CLI error code {code!r}", stderr)


def converter_version() -> str:
    """The CLI's converter_version, checked once per (node, cli file, mtime) and then cached."""
    node, cli = _paths()
    try:
        mtime = Path(cli).stat().st_mtime
    except OSError as exc:
        raise unavailable(f"converter CLI not found: {cli!r}") from exc
    key = (node, cli, mtime)
    with _version_lock:
        cached = _version_cache.get(key)
        if cached is not None:
            return cached
        version = call("version").get("converter_version")
        if not isinstance(version, str) or not version:
            raise failed("version op returned no converter_version")
        _version_cache[key] = version
        return version


def reset_version_cache() -> None:
    with _version_lock:
        _version_cache.clear()

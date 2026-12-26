"""HTTP API of the lab (FastAPI). Local use only: there is no login, so the server is meant to
listen on 127.0.0.1 and it refuses requests that come from another site's page.

    GET  /health
    GET  /experiments                       experiment files and their last run
    GET  /experiments/{name}                normalized settings of every stage
    POST /experiments/{name}/run            {"until": "chunk", "force_from": null}
    POST /experiments/{name}/ask            {"query": "...", "top_k": 5}
    GET  /runs  /runs/{id}                  run history, one run with settings and error
    GET  /runs/{id}/files                   output files of a run
    GET  /runs/{id}/files/{name}?offset&limit   lines of an output file
    GET  /compare?experiments=a,b           latest metrics side by side

The blog service (A) does not call this API. What it calls is a service of its own:
``aibw_rag.workspace``.
"""

from __future__ import annotations

import re
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, Query, Request
from fastapi import Path as PathParam
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__, studio
from .cli import compare, describe_run, list_experiment_files, preview_file
from .core.config import NAME_RE, ExperimentConfig, load_experiment
from .core.errors import ConfigError, DataError, RagError
from .core.stage import Lab
from .pipeline import STAGES, QuerySession, build_plan, experiment_fingerprint, run_experiment

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
_HOST = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?")
_MAX_SESSIONS = 4
_MAX_BODY_BYTES = 1024 * 1024  # every JSON body of this API is small
_UPLOAD_PREFIX = "/studio/files/"
RunId = Annotated[int, PathParam(ge=1, le=2**63 - 1)]  # SQLite row ids


def _request_host(header: str) -> str:
    """Host name of a ``Host`` header: lower case, without port, brackets or a final dot
    (``[::1]``, ``Localhost:8590`` and ``localhost.:8590`` are this machine too). Anything that
    is not plainly ``name`` or ``name:port`` gives '' and is refused, so that no reading of an
    odd value ("evil.example@127.0.0.1", "localhost#.evil.example") decides who is local."""
    match = _HOST.fullmatch(header.strip())
    return match[1].strip("[]").lower().rstrip(".") if match else ""


def _origin_host(origin: str) -> str:
    """Host name of an ``Origin`` header (``scheme://host[:port]``, nothing else)."""
    scheme, separator, rest = origin.strip().partition("://")
    if not separator or scheme.lower() not in ("http", "https"):
        return ""
    return _request_host(rest)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    until: str | None = None
    force_from: str | None = None


class AskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=2000)
    top_k: int | None = Field(default=None, ge=1, le=1000)


class NotFound(RagError):
    pass


def create_app(data_dir: Path, experiments_dir: Path, examples_dir: Path | None = None) -> FastAPI:
    if examples_dir is None:  # what the lab screen offers: the easy texts, else the study notes
        folders = (experiments_dir.parent / name for name in ("easy", "corpus"))
        examples_dir = next((folder for folder in folders if folder.is_dir()), None)
    # No interactive docs page: it would load its script from a CDN, and nothing this server
    # shows may come from another address. The description stays at /openapi.json.
    app = FastAPI(
        title="AI Blog Workspace RAG lab", version=__version__, docs_url=None, redoc_url=None
    )
    lab = Lab(data_dir)
    run_lock = threading.Lock()  # one pipeline run at a time
    sessions: OrderedDict[str, QuerySession] = OrderedDict()
    sessions_lock = threading.Lock()

    @app.middleware("http")
    async def local_only(request: Request, call_next: Any) -> Any:
        """Refuse requests a web page on another site could make the browser send here:
        a foreign ``Origin``, or a ``Host`` that is not this machine (DNS rebinding)."""
        if _request_host(request.headers.get("host") or "") not in _LOCAL_HOSTS:
            return _error(403, "FORBIDDEN_HOST", "this API only answers on localhost")
        origin = request.headers.get("origin")
        if origin is not None and _origin_host(origin) not in _LOCAL_HOSTS:
            return _error(403, "FORBIDDEN_ORIGIN", "requests from other sites are refused")
        # Browsers send Origin with every cross-site request that can change something; this
        # also covers one that says where it comes from only through the fetch metadata, and
        # reading requests of the screen: another site cannot see their answers, but some of them
        # make this computer work for a while.
        if (
            request.method not in ("GET", "HEAD", "OPTIONS")
            or request.url.path.startswith("/studio/")
        ) and request.headers.get("sec-fetch-site", "").strip().lower() == "cross-site":
            return _error(403, "FORBIDDEN_ORIGIN", "requests from other sites are refused")
        length = request.headers.get("content-length")
        if (
            length is not None
            and not request.url.path.startswith(_UPLOAD_PREFIX)  # uploads have their own limit
            and (not length.isdigit() or int(length) > _MAX_BODY_BYTES)
        ):
            return _error(413, "TOO_LARGE", "the request body is too large")
        return await call_next(request)

    @app.exception_handler(NotFound)
    async def _not_found(request: Request, exc: NotFound) -> JSONResponse:
        return _error(404, "NOT_FOUND", str(exc))

    @app.exception_handler(ConfigError)
    async def _config_error(request: Request, exc: ConfigError) -> JSONResponse:
        return _error(422, "INVALID_SETTINGS", str(exc))

    @app.exception_handler(DataError)
    async def _data_error(request: Request, exc: DataError) -> JSONResponse:
        return _error(409, "DATA_PROBLEM", str(exc))

    # Every error leaves in the same shape, also those raised by the framework itself.
    @app.exception_handler(RequestValidationError)
    async def _invalid_request(request: Request, exc: RequestValidationError) -> JSONResponse:
        problems = [
            f"{'.'.join(str(part) for part in e.get('loc', ()))}: {e.get('msg', 'invalid')}"
            for e in exc.errors()
        ]
        return _error(422, "INVALID_REQUEST", "; ".join(problems) or "invalid request")

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = "NOT_FOUND" if exc.status_code == 404 else "BAD_REQUEST"
        return _error(exc.status_code, code, str(exc.detail))

    @app.exception_handler(RagError)
    async def _lab_error(request: Request, exc: RagError) -> JSONResponse:
        return _error(500, "LAB_PROBLEM", str(exc))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        # The details go to the server log, not to the caller.
        return _error(500, "INTERNAL", "unexpected error; see the server log")

    def experiment(name: str) -> ExperimentConfig:
        # The name is checked before it becomes part of a path.
        if not NAME_RE.match(name):
            raise NotFound(f"experiment {name!r} does not exist")
        path = experiments_dir / f"{name}.toml"
        if not path.is_file():
            raise NotFound(f"experiment {name!r} does not exist")
        return load_experiment(path)

    def run_row(run_id: int) -> dict[str, Any]:
        row = lab.registry.get_run(run_id)
        if row is None:
            raise NotFound(f"run {run_id} does not exist")
        return row

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "app": "aibw-rag", "version": __version__}

    @app.get("/experiments")
    def experiments() -> dict[str, Any]:
        recorded = {e["name"]: e for e in lab.registry.list_experiments()}
        items = []
        for entry in list_experiment_files(experiments_dir):
            last = recorded.get(entry["name"])
            items.append(
                {
                    "name": entry["name"],
                    "valid": entry["valid"],
                    "error": entry.get("error"),
                    "description": entry.get("description"),
                    "retrievers": entry.get("retrievers", []),
                    "last_run": None
                    if last is None
                    else {
                        "stage": last["last_stage"],
                        "status": last["last_status"],
                        "at": last["last_run_at"],
                        "settings_versions": last["versions"],
                    },
                }
            )
        return {"experiments": items}

    @app.get("/experiments/{name}")
    def experiment_detail(name: str) -> dict[str, Any]:
        cfg = experiment(name)
        return {
            "name": cfg.name,
            "description": cfg.description,
            "settings": build_plan(cfg).summary(),
        }

    @app.post("/experiments/{name}/run")
    def run(name: str, body: RunRequest) -> JSONResponse:
        cfg = experiment(name)
        for field, value in (("until", body.until), ("force_from", body.force_from)):
            if value is not None and value not in STAGES:
                raise ConfigError(f"{field} must be one of {list(STAGES)}")
        with run_lock:
            result = run_experiment(lab, cfg, until=body.until, force_from=body.force_from)
        summary = describe_run(lab, result)
        # A failed stage is a recorded outcome of the request, not a server fault.
        return JSONResponse(summary, status_code=200 if result.ok else 409)

    @app.post("/experiments/{name}/ask")
    def ask(name: str, body: AskRequest) -> dict[str, Any]:
        cfg = experiment(name)
        key = experiment_fingerprint(cfg)
        with sessions_lock:
            session = sessions.get(key)
            if session is not None and not session.is_current():
                del sessions[key]  # its outputs were replaced by a forced re-run
                session = None
            if session is not None:
                sessions.move_to_end(key)
        if session is None:
            session = QuerySession(lab, cfg)
            with sessions_lock:
                sessions[key] = session
                while len(sessions) > _MAX_SESSIONS:
                    sessions.popitem(last=False)
        return session.ask(body.query, top_k=body.top_k)

    @app.get("/runs")
    def runs(
        experiment: str | None = None,
        stage: str | None = None,
        status: str | None = None,
        limit: int = Query(default=50, ge=1, le=1000),
    ) -> dict[str, Any]:
        return {
            "runs": lab.registry.list_runs(
                experiment=experiment, stage=stage, status=status, limit=limit
            )
        }

    @app.get("/runs/{run_id}")
    def run_detail(run_id: RunId) -> dict[str, Any]:
        return run_row(run_id)

    @app.get("/runs/{run_id}/files")
    def run_files(run_id: RunId) -> dict[str, Any]:
        row = run_row(run_id)
        ref = lab.store.find(row["stage"], row["key"]) if row["artifact_dir"] else None
        if ref is None:
            raise NotFound(f"run {run_id} has no stored output")
        return {"run_id": run_id, "files": ref.manifest()["files"]}

    @app.get("/runs/{run_id}/files/{name:path}")
    def run_file(
        run_id: RunId,
        name: str,
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=20, ge=1, le=1000),
    ) -> dict[str, Any]:
        row = run_row(run_id)
        ref = lab.store.find(row["stage"], row["key"]) if row["artifact_dir"] else None
        if ref is None:
            raise NotFound(f"run {run_id} has no stored output")
        try:
            return preview_file(ref, name, offset=offset, limit=limit)
        except DataError as exc:
            raise NotFound(str(exc)) from exc

    @app.get("/compare")
    def compare_experiments(experiments: str = "") -> dict[str, Any]:
        names = [n for n in (part.strip() for part in experiments.split(",")) if n]
        return compare(lab, names)

    studio.attach(app, lab, run_lock, examples_dir)  # the lab screen: / and /studio/*

    return app


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)

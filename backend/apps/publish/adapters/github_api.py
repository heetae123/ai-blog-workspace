"""GitHub REST API over ``urllib`` (MODULE_CONTRACTS 17.5). No new dependency.

The HTTP layer sits behind ``Transport`` so tests can replace it. One request is one attempt:
retry is the job layer's business (A09). There is no ``force`` update anywhere. Tokens, file
content and response bodies are never logged and never put into exception messages.
"""

from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

from django.conf import settings

from apps.publish.adapters.base import (
    DEFAULT_BLOB_MAX_BYTES,
    BranchHead,
    GitHubAuthError,
    GitHubConflict,
    GitHubError,
    GitHubForbidden,
    GitHubInvalid,
    GitHubNotFound,
    GitHubProtected,
    GitHubRateLimited,
    GitHubTimeout,
    GitHubTooLarge,
    GitHubUnavailable,
    PullRequest,
    RepoInfo,
    TreeChange,
)

DEFAULT_BASE_URL = "https://api.github.com"
API_VERSION = "2022-11-28"
CONNECT_TIMEOUT_SECONDS = 5
READ_TIMEOUT_SECONDS = 30
MAX_RETRY_AFTER = 3600
DEFAULT_RETRY_AFTER = 60
_JSON_LIMIT = 16 * 1024 * 1024
_PROTECTED_HINTS = (
    "protected branch",
    "required status check",
    "must be made through a pull request",
    "required review",
)


class TransportTimeout(Exception):  # noqa: N818
    pass


class TransportError(Exception):
    pass


@dataclass(frozen=True)
class HttpResponse:
    status: int
    headers: Mapping[str, str]  # lower-case names
    body: bytes


class Transport(Protocol):
    def request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
        max_bytes: int,
    ) -> HttpResponse:
        """Raises TransportTimeout / TransportError; HTTP error statuses are returned."""
        ...


class _SameHostRedirects(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only inside the same scheme and host (17.5)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        old, new = urllib.parse.urlsplit(req.full_url), urllib.parse.urlsplit(newurl)
        if (old.scheme, old.netloc) != (new.scheme, new.netloc):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class UrllibTransport:
    def request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes | None,
        timeout: float,
        max_bytes: int,
    ) -> HttpResponse:
        parts = urllib.parse.urlsplit(url)
        if parts.scheme == "http" and parts.hostname not in ("127.0.0.1", "localhost"):
            raise TransportError("only https is allowed")
        if parts.scheme not in ("http", "https"):
            raise TransportError("unsupported scheme")
        req = urllib.request.Request(url, data=body, method=method, headers=dict(headers))
        opener = urllib.request.build_opener(_SameHostRedirects())
        try:
            with opener.open(req, timeout=timeout) as resp:
                return HttpResponse(
                    resp.status,
                    {k.lower(): v for k, v in resp.headers.items()},
                    resp.read(max_bytes + 1),
                )
        except urllib.error.HTTPError as exc:
            try:
                return HttpResponse(
                    exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read(65536)
                )
            finally:
                exc.close()
        except TimeoutError as exc:
            raise TransportTimeout(type(exc).__name__) from exc
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                raise TransportTimeout("timeout") from exc
            raise TransportError(type(exc.reason).__name__) from exc
        except OSError as exc:
            raise TransportError(type(exc).__name__) from exc


def _quote(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def _quote_path(value: str) -> str:
    return urllib.parse.quote(value, safe="/")


def _message(response: HttpResponse) -> str:
    try:
        data = json.loads(response.body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return ""
    return str(data.get("message", "")).lower() if isinstance(data, dict) else ""


def _retry_after(headers: Mapping[str, str]) -> int:
    raw = headers.get("retry-after")
    if raw is not None:
        try:
            return max(1, min(int(float(raw)), MAX_RETRY_AFTER))
        except ValueError:
            return DEFAULT_RETRY_AFTER
    reset = headers.get("x-ratelimit-reset")
    if reset is not None:
        try:
            return max(1, min(int(reset) - int(time.time()), MAX_RETRY_AFTER))
        except ValueError:
            return DEFAULT_RETRY_AFTER
    return DEFAULT_RETRY_AFTER


def _is_rate_limit(response: HttpResponse) -> bool:
    if response.status == 429:
        return True
    if response.status != 403:
        return False
    return response.headers.get("x-ratelimit-remaining") == "0" or "retry-after" in response.headers


def raise_for_status(response: HttpResponse) -> None:
    """Map an HTTP error status to the adapter exceptions (17.5 table)."""
    status = response.status
    if status < 400:
        return
    if status == 401:
        raise GitHubAuthError("unauthorized")
    if _is_rate_limit(response):
        raise GitHubRateLimited(_retry_after(response.headers))
    message = _message(response)
    if any(hint in message for hint in _PROTECTED_HINTS):
        raise GitHubProtected("protected branch")
    if status == 403:
        raise GitHubForbidden("forbidden")
    if status == 404:
        raise GitHubNotFound("not found")
    if status == 409:
        raise GitHubConflict("conflict")
    if status == 422:
        if "not a fast forward" in message or "already exists" in message:
            raise GitHubConflict("conflict")
        raise GitHubInvalid("unprocessable")
    if status >= 500:
        raise GitHubUnavailable(f"status {status}")
    raise GitHubInvalid(f"status {status}")


def _pull(data: Mapping[str, Any]) -> PullRequest:
    merged = bool(data.get("merged") or data.get("merged_at"))
    head = data.get("head") or {}
    base = data.get("base") or {}
    return PullRequest(
        number=int(data["number"]),
        state="OPEN" if data.get("state") == "open" else "CLOSED",
        merged=merged,
        merge_commit_sha=(data.get("merge_commit_sha") or None) if merged else None,
        head_branch=str(head.get("ref", "")),
        base_branch=str(base.get("ref", "")),
        html_url=str(data.get("html_url", "")),
    )


def _repo(data: Mapping[str, Any]) -> RepoInfo:
    owner = data.get("owner") or {}
    permissions = data.get("permissions") or {}
    return RepoInfo(
        owner=str(owner.get("login", "")),
        name=str(data["name"]),
        private=bool(data.get("private")),
        default_branch=str(data.get("default_branch", "")),
        can_push=bool(permissions.get("push")),
        html_url=str(data.get("html_url", "")),
    )


class GitHubApiAdapter:
    def __init__(
        self,
        token_provider: Callable[[], str],
        *,
        transport: Transport | None = None,
        base_url: str | None = None,
    ) -> None:
        self._token = token_provider
        self._transport: Transport = transport or UrllibTransport()
        self._base = (
            base_url or getattr(settings, "AIBW_GITHUB_API_BASE", "") or DEFAULT_BASE_URL
        ).rstrip("/")

    # --- plumbing ------------------------------------------------------------------------
    def _call(
        self,
        method: str,
        path: str,
        *,
        query: Mapping[str, str] | None = None,
        payload: Mapping[str, Any] | None = None,
        max_bytes: int = _JSON_LIMIT,
        allow_not_found: bool = False,
    ) -> HttpResponse | None:
        url = self._base + path
        if query:
            url += "?" + urllib.parse.urlencode(query, safe=",:")
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": API_VERSION,
            "User-Agent": "ai-blog-workspace",
            "Authorization": f"Bearer {self._token()}",
        }
        body = None
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            response = self._transport.request(
                method,
                url,
                headers=headers,
                body=body,
                timeout=CONNECT_TIMEOUT_SECONDS + READ_TIMEOUT_SECONDS,
                max_bytes=max_bytes,
            )
        except TransportTimeout as exc:
            raise GitHubTimeout("timeout") from exc
        except TransportError as exc:
            raise GitHubUnavailable("network") from exc
        if allow_not_found and response.status == 404:
            return None
        raise_for_status(response)
        return response

    def _json(self, response: HttpResponse | None) -> Any:
        if response is None:
            raise GitHubNotFound("not found")
        try:
            return json.loads(response.body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise GitHubUnavailable("malformed response") from exc

    def _get(self, path: str, **kw: Any) -> Any:
        return self._json(self._call("GET", path, **kw))

    @staticmethod
    def _repo_path(owner: str, repo: str) -> str:
        return f"/repos/{_quote(owner)}/{_quote(repo)}"

    # --- Protocol ------------------------------------------------------------------------
    def viewer(self) -> str:
        return str(self._get("/user")["login"])

    def list_repositories(
        self, *, page: int = 1, per_page: int = 50
    ) -> tuple[list[RepoInfo], bool]:
        response = self._call(
            "GET",
            "/user/repos",
            query={
                "affiliation": "owner,collaborator,organization_member",
                "sort": "full_name",
                "per_page": str(per_page),
                "page": str(page),
            },
        )
        data = self._json(response)
        if not isinstance(data, list):
            raise GitHubUnavailable("malformed response")
        items = [_repo(row) for row in data]
        assert response is not None
        link = response.headers.get("link", "")
        has_next = 'rel="next"' in link if link else len(items) >= per_page
        return items, has_next

    def get_repository(self, owner: str, repo: str) -> RepoInfo:
        return _repo(self._get(self._repo_path(owner, repo)))

    def get_branch(self, owner: str, repo: str, branch: str) -> BranchHead:
        data = self._get(f"{self._repo_path(owner, repo)}/branches/{_quote_path(branch)}")
        commit = data["commit"]
        return BranchHead(
            name=str(data.get("name", branch)),
            commit_sha=str(commit["sha"]),
            tree_sha=str(commit["commit"]["tree"]["sha"]),
            protected=bool(data.get("protected")),
        )

    def get_blob_sha(self, owner: str, repo: str, ref: str, path: str) -> str | None:
        response = self._call(
            "GET",
            f"{self._repo_path(owner, repo)}/contents/{_quote_path(path)}",
            query={"ref": ref},
            allow_not_found=True,
        )
        if response is None:
            return None
        data = self._json(response)
        if not isinstance(data, dict) or data.get("type") not in (None, "file"):
            raise GitHubInvalid("path is not a file")
        return str(data["sha"])

    def get_blob(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = DEFAULT_BLOB_MAX_BYTES
    ) -> bytes:
        data = self._get(
            f"{self._repo_path(owner, repo)}/git/blobs/{_quote(blob_sha)}",
            max_bytes=max_bytes * 2 + 4096,
        )
        if int(data.get("size", 0)) > max_bytes:
            raise GitHubTooLarge("blob too large")
        if data.get("encoding") != "base64":
            raise GitHubInvalid("unexpected blob encoding")
        try:
            return base64.b64decode(str(data["content"]))
        except ValueError as exc:
            raise GitHubUnavailable("malformed response") from exc

    def create_blob(self, owner: str, repo: str, content: bytes) -> str:
        data = self._json(
            self._call(
                "POST",
                f"{self._repo_path(owner, repo)}/git/blobs",
                payload={
                    "content": base64.b64encode(content).decode("ascii"),
                    "encoding": "base64",
                },
            )
        )
        return str(data["sha"])

    def create_tree(
        self, owner: str, repo: str, *, base_tree_sha: str, changes: Sequence[TreeChange]
    ) -> str:
        tree = [
            {"path": c.path, "mode": "100644", "type": "blob", "sha": c.blob_sha} for c in changes
        ]
        data = self._json(
            self._call(
                "POST",
                f"{self._repo_path(owner, repo)}/git/trees",
                payload={"base_tree": base_tree_sha, "tree": tree},
            )
        )
        return str(data["sha"])

    def create_commit(
        self, owner: str, repo: str, *, message: str, tree_sha: str, parent_sha: str
    ) -> str:
        data = self._json(
            self._call(
                "POST",
                f"{self._repo_path(owner, repo)}/git/commits",
                payload={"message": message, "tree": tree_sha, "parents": [parent_sha]},
            )
        )
        return str(data["sha"])

    def update_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None:
        self._call(
            "PATCH",
            f"{self._repo_path(owner, repo)}/git/refs/heads/{_quote_path(branch)}",
            payload={"sha": commit_sha, "force": False},
        )

    def create_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None:
        self._call(
            "POST",
            f"{self._repo_path(owner, repo)}/git/refs",
            payload={"ref": f"refs/heads/{branch}", "sha": commit_sha},
        )

    def get_branch_sha(self, owner: str, repo: str, branch: str) -> str | None:
        response = self._call(
            "GET",
            f"{self._repo_path(owner, repo)}/git/ref/heads/{_quote_path(branch)}",
            allow_not_found=True,
        )
        if response is None:
            return None
        data = self._json(response)
        if not isinstance(data, dict):  # a prefix match lists several refs
            return None
        return str(data["object"]["sha"])

    def find_pull_request(
        self, owner: str, repo: str, *, head_branch: str, base_branch: str
    ) -> PullRequest | None:
        data = self._get(
            f"{self._repo_path(owner, repo)}/pulls",
            query={"head": f"{owner}:{head_branch}", "base": base_branch, "state": "all"},
        )
        if not isinstance(data, list) or not data:
            return None
        return _pull(data[0])

    def create_pull_request(
        self, owner: str, repo: str, *, title: str, body: str, head_branch: str, base_branch: str
    ) -> PullRequest:
        data = self._json(
            self._call(
                "POST",
                f"{self._repo_path(owner, repo)}/pulls",
                payload={"title": title, "body": body, "head": head_branch, "base": base_branch},
            )
        )
        return _pull(data)

    def get_pull_request(self, owner: str, repo: str, number: int) -> PullRequest:
        return _pull(self._get(f"{self._repo_path(owner, repo)}/pulls/{int(number)}"))


__all__ = ["GitHubApiAdapter", "GitHubError", "HttpResponse", "Transport", "UrllibTransport"]

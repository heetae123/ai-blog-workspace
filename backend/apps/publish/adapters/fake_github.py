"""TEST-only GitHub adapter (MODULE_CONTRACTS 7 and 17.5). A complete implementation of the
``GitHubAdapter`` Protocol, not a stub: blobs use git's real object ids, trees are kept as flat
path maps (what ``base_tree`` produces), ``update_branch`` refuses non-fast-forward updates and
protected branches, and pull requests can be merged or closed from the test side. State lives in
files under ``settings.AIBW_DATA_DIR/fake_github/<owner_id>/`` so the API process and the worker
share it:

    repos/<owner>__<repo>/repo.json | refs.json | pulls.json | objects/{blobs,trees,commits}/<sha>
    faults.json                      injected failures (see ``inject_fault``)

The fake never makes a network call. It still asks A10 for the access token on every operation, so
connection states (``REAUTH_REQUIRED`` ...) reach the publish code exactly as with the real one.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import uuid
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, TypeVar

from django.conf import settings

from apps.accounts.interfaces import connection_status, get_access_token
from apps.publish.adapters.base import (
    DEFAULT_BLOB_MAX_BYTES,
    BranchHead,
    GitHubAuthError,
    GitHubConflict,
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
    git_blob_sha,
)

T = TypeVar("T")
_LOCK = threading.RLock()

FAULT_ERRORS = (
    "TIMEOUT",
    "AUTH",
    "RATE_LIMIT",
    "FORBIDDEN",
    "NOT_FOUND",
    "UNAVAILABLE",
    "CONFLICT",
    "PROTECTED",
    "LOST_RESPONSE",
)
READ_OPS = (
    "viewer",
    "list_repositories",
    "get_repository",
    "get_branch",
    "get_blob_sha",
    "get_blob",
    "get_branch_sha",
    "find_pull_request",
    "get_pull_request",
)
WRITE_OPS = (
    "create_blob",
    "create_tree",
    "create_commit",
    "update_branch",
    "create_branch",
    "create_pull_request",
)


def _root(owner_id: uuid.UUID) -> Path:
    return Path(settings.AIBW_DATA_DIR) / "fake_github" / str(owner_id)


def _repo_dir(owner_id: uuid.UUID, owner: str, repo: str) -> Path:
    return _root(owner_id) / "repos" / f"{owner.lower()}__{repo.lower()}"


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(json.dumps(data, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def _sha1(kind: str, payload: Any) -> str:
    raw = json.dumps(payload, sort_keys=True).encode("utf-8")
    return hashlib.sha1(kind.encode() + b" " + raw, usedforsecurity=False).hexdigest()


# --- repository storage -----------------------------------------------------------------------


class _Repo:
    def __init__(self, owner_id: uuid.UUID, owner: str, repo: str) -> None:
        self.dir = _repo_dir(owner_id, owner, repo)

    def exists(self) -> bool:
        return (self.dir / "repo.json").exists()

    @property
    def meta(self) -> dict[str, Any]:
        data = _read_json(self.dir / "repo.json", None)
        if not isinstance(data, dict):
            raise GitHubNotFound("repository not found")
        return data

    def save_meta(self, meta: dict[str, Any]) -> None:
        _write_json(self.dir / "repo.json", meta)

    @property
    def refs(self) -> dict[str, str]:
        return dict(_read_json(self.dir / "refs.json", {}))

    def save_refs(self, refs: Mapping[str, str]) -> None:
        _write_json(self.dir / "refs.json", dict(refs))

    @property
    def pulls(self) -> list[dict[str, Any]]:
        return list(_read_json(self.dir / "pulls.json", []))

    def save_pulls(self, pulls: list[dict[str, Any]]) -> None:
        _write_json(self.dir / "pulls.json", pulls)

    # objects
    def put_blob(self, content: bytes) -> str:
        sha = git_blob_sha(content)
        path = self.dir / "objects" / "blobs" / sha
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        return sha

    def blob(self, sha: str) -> bytes:
        try:
            return (self.dir / "objects" / "blobs" / sha).read_bytes()
        except FileNotFoundError as exc:
            raise GitHubNotFound("blob not found") from exc

    def has_blob(self, sha: str) -> bool:
        return (self.dir / "objects" / "blobs" / sha).exists()

    def put_tree(self, entries: Mapping[str, str]) -> str:
        sha = _sha1("tree", dict(entries))
        _write_json(self.dir / "objects" / "trees" / f"{sha}.json", {"entries": dict(entries)})
        return sha

    def tree(self, sha: str) -> dict[str, str]:
        data = _read_json(self.dir / "objects" / "trees" / f"{sha}.json", None)
        if data is None:
            raise GitHubNotFound("tree not found")
        return dict(data["entries"])

    def put_commit(self, *, message: str, tree: str, parents: Sequence[str]) -> str:
        body = {
            "message": message,
            "tree": tree,
            "parents": list(parents),
            "nonce": uuid.uuid4().hex,
        }
        sha = _sha1("commit", body)
        _write_json(self.dir / "objects" / "commits" / f"{sha}.json", body)
        return sha

    def commit(self, sha: str) -> dict[str, Any]:
        data = _read_json(self.dir / "objects" / "commits" / f"{sha}.json", None)
        if data is None:
            raise GitHubNotFound("commit not found")
        return dict(data)

    def is_ancestor(self, ancestor: str, descendant: str) -> bool:
        seen: set[str] = set()
        todo = [descendant]
        while todo:
            sha = todo.pop()
            if sha == ancestor:
                return True
            if sha in seen:
                continue
            seen.add(sha)
            todo.extend(self.commit(sha)["parents"])
        return False

    def resolve(self, ref: str) -> str:
        refs = self.refs
        if ref in refs:
            return refs[ref]
        if (self.dir / "objects" / "commits" / f"{ref}.json").exists():
            return ref
        raise GitHubNotFound("ref not found")


def _repo_info(repo: _Repo) -> RepoInfo:
    meta = repo.meta
    return RepoInfo(
        owner=meta["owner"],
        name=meta["name"],
        private=bool(meta["private"]),
        default_branch=meta["default_branch"],
        can_push=bool(meta["can_push"]),
        html_url=f"https://github.com/{meta['owner']}/{meta['name']}",
    )


# --- test controls ----------------------------------------------------------------------------


def seed_repository(
    owner_id: uuid.UUID,
    owner: str,
    repo: str,
    *,
    private: bool,
    default_branch: str,
    can_push: bool = True,
    files: Mapping[str, bytes] | None = None,
) -> None:
    """Create a repository with one initial commit on ``default_branch``."""
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        store.save_meta(
            {
                "owner": owner,
                "name": repo,
                "private": private,
                "default_branch": default_branch,
                "can_push": can_push,
                "protected": [],
            }
        )
        entries = {path: store.put_blob(content) for path, content in (files or {}).items()}
        commit = store.put_commit(message="initial", tree=store.put_tree(entries), parents=[])
        store.save_refs({default_branch: commit})


def create_branch_from(
    owner_id: uuid.UUID, owner: str, repo: str, branch: str, *, from_branch: str
) -> None:
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        refs = store.refs
        refs[branch] = refs[from_branch]
        store.save_refs(refs)


def set_can_push(owner_id: uuid.UUID, owner: str, repo: str, can_push: bool) -> None:
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        meta = store.meta
        meta["can_push"] = can_push
        store.save_meta(meta)


def remove_repository(owner_id: uuid.UUID, owner: str, repo: str) -> None:
    import shutil

    with _LOCK:
        shutil.rmtree(_repo_dir(owner_id, owner, repo), ignore_errors=True)


def remove_branch(owner_id: uuid.UUID, owner: str, repo: str, branch: str) -> None:
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        refs = store.refs
        refs.pop(branch, None)
        store.save_refs(refs)


def protect_branch(owner_id: uuid.UUID, owner: str, repo: str, branch: str) -> None:
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        meta = store.meta
        if branch not in meta["protected"]:
            meta["protected"].append(branch)
        store.save_meta(meta)


def external_commit(
    owner_id: uuid.UUID,
    owner: str,
    repo: str,
    branch: str,
    changes: Mapping[str, bytes | None],
    *,
    message: str = "external change",
) -> str:
    """Someone commits to ``branch`` outside the service (protection does not apply)."""
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        refs = store.refs
        head = refs[branch]
        entries = store.tree(store.commit(head)["tree"])
        for path, content in changes.items():
            if content is None:
                entries.pop(path, None)
            else:
                entries[path] = store.put_blob(content)
        commit = store.put_commit(message=message, tree=store.put_tree(entries), parents=[head])
        refs[branch] = commit
        store.save_refs(refs)
        return commit


def _pull_obj(raw: Mapping[str, Any], owner: str, repo: str) -> PullRequest:
    return PullRequest(
        number=int(raw["number"]),
        state="OPEN" if raw["state"] == "open" else "CLOSED",
        merged=bool(raw["merged"]),
        merge_commit_sha=raw.get("merge_commit_sha"),
        head_branch=raw["head"],
        base_branch=raw["base"],
        html_url=f"https://github.com/{owner}/{repo}/pull/{raw['number']}",
    )


def merge_pull_request(owner_id: uuid.UUID, owner: str, repo: str, number: int) -> str:
    """Merge the PR: the head's changes are applied to the base branch with a merge commit."""
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        pulls = store.pulls
        raw = next(p for p in pulls if p["number"] == number)
        if raw["state"] != "open":
            raise ValueError("pull request is not open")
        refs = store.refs
        head_commit = store.commit(refs[raw["head"]])
        parent_tree = store.tree(store.commit(head_commit["parents"][0])["tree"])
        head_tree = store.tree(head_commit["tree"])
        base_head = refs[raw["base"]]
        entries = store.tree(store.commit(base_head)["tree"])
        for path in set(parent_tree) | set(head_tree):
            if head_tree.get(path) == parent_tree.get(path):
                continue
            if path in head_tree:
                entries[path] = head_tree[path]
            else:
                entries.pop(path, None)
        merge = store.put_commit(
            message=f"Merge pull request #{number}",
            tree=store.put_tree(entries),
            parents=[base_head, refs[raw["head"]]],
        )
        refs[raw["base"]] = merge
        store.save_refs(refs)
        raw.update(state="closed", merged=True, merge_commit_sha=merge)
        store.save_pulls(pulls)
        return merge


def close_pull_request(owner_id: uuid.UUID, owner: str, repo: str, number: int) -> None:
    with _LOCK:
        store = _Repo(owner_id, owner, repo)
        pulls = store.pulls
        raw = next(p for p in pulls if p["number"] == number)
        raw["state"] = "closed"
        store.save_pulls(pulls)


def inject_fault(owner_id: uuid.UUID, op: str, error: str, times: int = 1) -> None:
    """Make the next ``times`` calls of ``op`` (``"*"`` = any) fail with ``error``.

    ``LOST_RESPONSE`` applies the operation and then raises ``GitHubUnavailable``.
    """
    if error not in FAULT_ERRORS:
        raise ValueError(f"unknown fault {error!r}")
    if op != "*" and op not in READ_OPS + WRITE_OPS:
        raise ValueError(f"unknown operation {op!r}")
    with _LOCK:
        state = _read_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})
        state["faults"].append({"op": op, "error": error, "times": times})
        _write_json(_root(owner_id) / "faults.json", state)


def set_option(owner_id: uuid.UUID, name: str, value: Any) -> None:
    """Options: ``retry_after`` (seconds for RATE_LIMIT)."""
    with _LOCK:
        state = _read_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})
        state["options"][name] = value
        _write_json(_root(owner_id) / "faults.json", state)


def clear_faults(owner_id: uuid.UUID) -> None:
    with _LOCK:
        _write_json(_root(owner_id) / "faults.json", {"faults": [], "options": {}})


def pending_faults(owner_id: uuid.UUID) -> list[dict[str, Any]]:
    state = _read_json(_root(owner_id) / "faults.json", {"faults": []})
    return [f for f in state["faults"] if f["times"] > 0]


# --- assertions helpers -----------------------------------------------------------------------


def branch_head(owner_id: uuid.UUID, owner: str, repo: str, branch: str) -> str | None:
    return _Repo(owner_id, owner, repo).refs.get(branch)


def branch_files(owner_id: uuid.UUID, owner: str, repo: str, branch: str) -> dict[str, bytes]:
    store = _Repo(owner_id, owner, repo)
    head = store.refs.get(branch)
    if head is None:
        return {}
    return {p: store.blob(s) for p, s in store.tree(store.commit(head)["tree"]).items()}


def read_file(owner_id: uuid.UUID, owner: str, repo: str, branch: str, path: str) -> bytes | None:
    return branch_files(owner_id, owner, repo, branch).get(path)


def commit_messages(owner_id: uuid.UUID, owner: str, repo: str, branch: str) -> list[str]:
    """Commit messages from the branch head back to the first commit (first parent)."""
    store = _Repo(owner_id, owner, repo)
    sha = store.refs.get(branch)
    messages: list[str] = []
    while sha:
        commit = store.commit(sha)
        messages.append(commit["message"])
        sha = commit["parents"][0] if commit["parents"] else None
    return messages


def pulls_of(owner_id: uuid.UUID, owner: str, repo: str) -> list[dict[str, Any]]:
    return _Repo(owner_id, owner, repo).pulls


def branches(owner_id: uuid.UUID, owner: str, repo: str) -> list[str]:
    return sorted(_Repo(owner_id, owner, repo).refs)


# --- the adapter ------------------------------------------------------------------------------


class FakeGitHubAdapter:
    def __init__(self, owner_id: uuid.UUID) -> None:
        self.owner_id = owner_id
        self._options: dict[str, Any] = {}

    def _run(self, op: str, work: Callable[[], T]) -> T:
        get_access_token(self.owner_id, "GITHUB")  # connection state reaches us as in real use
        with _LOCK:
            state = _read_json(_root(self.owner_id) / "faults.json", {"faults": [], "options": {}})
            fault = None
            for item in state["faults"]:
                if item["op"] in (op, "*") and item["times"] > 0:
                    item["times"] -= 1
                    fault = item["error"]
                    _write_json(_root(self.owner_id) / "faults.json", state)
                    break
            self._options = state["options"]
            if fault is not None and fault != "LOST_RESPONSE":
                raise self._fault(fault)
            result = work()
            if fault == "LOST_RESPONSE":
                raise GitHubUnavailable("response lost")
            return result

    def _fault(self, fault: str) -> Exception:
        if fault == "TIMEOUT":
            return GitHubTimeout("injected")
        if fault == "AUTH":
            return GitHubAuthError("injected")
        if fault == "RATE_LIMIT":
            return GitHubRateLimited(int(self._options.get("retry_after", 60)))
        if fault == "FORBIDDEN":
            return GitHubForbidden("injected")
        if fault == "NOT_FOUND":
            return GitHubNotFound("injected")
        if fault == "CONFLICT":
            return GitHubConflict("injected")
        if fault == "PROTECTED":
            return GitHubProtected("injected")
        return GitHubUnavailable("injected")

    def _repo(self, owner: str, repo: str) -> _Repo:
        store = _Repo(self.owner_id, owner, repo)
        if not store.exists():
            raise GitHubNotFound("repository not found")
        return store

    # --- Protocol ------------------------------------------------------------------------
    def viewer(self) -> str:
        return self._run(
            "viewer",
            lambda: connection_status(self.owner_id, "GITHUB").account_label or "unknown",
        )

    def list_repositories(
        self, *, page: int = 1, per_page: int = 50
    ) -> tuple[list[RepoInfo], bool]:
        def work() -> tuple[list[RepoInfo], bool]:
            base = _root(self.owner_id) / "repos"
            stores = [
                _Repo(self.owner_id, *d.name.split("__", 1)) for d in sorted(base.glob("*__*"))
            ]
            infos = sorted(
                (_repo_info(s) for s in stores if s.exists()),
                key=lambda i: f"{i.owner}/{i.name}".lower(),
            )
            start = (page - 1) * per_page
            return infos[start : start + per_page], len(infos) > start + per_page

        return self._run("list_repositories", work)

    def get_repository(self, owner: str, repo: str) -> RepoInfo:
        return self._run("get_repository", lambda: _repo_info(self._repo(owner, repo)))

    def get_branch(self, owner: str, repo: str, branch: str) -> BranchHead:
        def work() -> BranchHead:
            store = self._repo(owner, repo)
            sha = store.refs.get(branch)
            if sha is None:
                raise GitHubNotFound("branch not found")
            return BranchHead(
                name=branch,
                commit_sha=sha,
                tree_sha=store.commit(sha)["tree"],
                protected=branch in store.meta["protected"],
            )

        return self._run("get_branch", work)

    def get_blob_sha(self, owner: str, repo: str, ref: str, path: str) -> str | None:
        def work() -> str | None:
            store = self._repo(owner, repo)
            commit = store.commit(store.resolve(ref))
            return store.tree(commit["tree"]).get(path)

        return self._run("get_blob_sha", work)

    def get_blob(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = DEFAULT_BLOB_MAX_BYTES
    ) -> bytes:
        def work() -> bytes:
            content = self._repo(owner, repo).blob(blob_sha)
            if len(content) > max_bytes:
                raise GitHubTooLarge("blob too large")
            return content

        return self._run("get_blob", work)

    def create_blob(self, owner: str, repo: str, content: bytes) -> str:
        return self._run("create_blob", lambda: self._repo(owner, repo).put_blob(content))

    def create_tree(
        self, owner: str, repo: str, *, base_tree_sha: str, changes: Sequence[TreeChange]
    ) -> str:
        def work() -> str:
            store = self._repo(owner, repo)
            entries = store.tree(base_tree_sha)
            for change in changes:
                if change.blob_sha is None:
                    entries.pop(change.path, None)
                elif store.has_blob(change.blob_sha):
                    entries[change.path] = change.blob_sha
                else:
                    raise GitHubInvalid("blob does not exist")
            return store.put_tree(entries)

        return self._run("create_tree", work)

    def create_commit(
        self, owner: str, repo: str, *, message: str, tree_sha: str, parent_sha: str
    ) -> str:
        def work() -> str:
            store = self._repo(owner, repo)
            store.tree(tree_sha)
            store.commit(parent_sha)
            return store.put_commit(message=message, tree=tree_sha, parents=[parent_sha])

        return self._run("create_commit", work)

    def update_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None:
        def work() -> None:
            store = self._repo(owner, repo)
            refs = store.refs
            current = refs.get(branch)
            if current is None:
                raise GitHubNotFound("branch not found")
            if branch in store.meta["protected"]:
                raise GitHubProtected("protected branch")
            if not store.is_ancestor(current, commit_sha):
                raise GitHubConflict("not a fast forward")
            refs[branch] = commit_sha
            store.save_refs(refs)

        self._run("update_branch", work)

    def create_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None:
        def work() -> None:
            store = self._repo(owner, repo)
            refs = store.refs
            if branch in refs:
                raise GitHubConflict("reference already exists")
            store.commit(commit_sha)
            refs[branch] = commit_sha
            store.save_refs(refs)

        self._run("create_branch", work)

    def get_branch_sha(self, owner: str, repo: str, branch: str) -> str | None:
        return self._run("get_branch_sha", lambda: self._repo(owner, repo).refs.get(branch))

    def find_pull_request(
        self, owner: str, repo: str, *, head_branch: str, base_branch: str
    ) -> PullRequest | None:
        def work() -> PullRequest | None:
            store = self._repo(owner, repo)
            matches = [
                p for p in store.pulls if p["head"] == head_branch and p["base"] == base_branch
            ]
            if not matches:
                return None
            return _pull_obj(max(matches, key=lambda p: p["number"]), owner, repo)

        return self._run("find_pull_request", work)

    def create_pull_request(
        self, owner: str, repo: str, *, title: str, body: str, head_branch: str, base_branch: str
    ) -> PullRequest:
        def work() -> PullRequest:
            store = self._repo(owner, repo)
            refs = store.refs
            if head_branch not in refs or base_branch not in refs:
                raise GitHubInvalid("branch does not exist")
            pulls = store.pulls
            raw = {
                "number": len(pulls) + 1,
                "state": "open",
                "merged": False,
                "merge_commit_sha": None,
                "head": head_branch,
                "base": base_branch,
                "title": title,
                "body": body,
            }
            pulls.append(raw)
            store.save_pulls(pulls)
            return _pull_obj(raw, owner, repo)

        return self._run("create_pull_request", work)

    def get_pull_request(self, owner: str, repo: str, number: int) -> PullRequest:
        def work() -> PullRequest:
            store = self._repo(owner, repo)
            for raw in store.pulls:
                if raw["number"] == number:
                    return _pull_obj(raw, owner, repo)
            raise GitHubNotFound("pull request not found")

        return self._run("get_pull_request", work)

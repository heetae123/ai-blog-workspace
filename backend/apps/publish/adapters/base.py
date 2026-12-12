"""GitHub adapter Protocol, value objects and adapter exceptions (MODULE_CONTRACTS 17.5)."""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

DEFAULT_BLOB_MAX_BYTES = 3 * 1024 * 1024


class GitHubError(Exception):
    """Base of every adapter exception. Carries no response body, token or file content."""


class GitHubNotFound(GitHubError):  # noqa: N818 - names fixed by the contract
    pass


class GitHubAuthError(GitHubError):
    pass


class GitHubForbidden(GitHubError):
    def __init__(self, reason: str = "") -> None:
        super().__init__(reason)
        self.reason = reason


class GitHubRateLimited(GitHubError):
    def __init__(self, retry_after_seconds: int = 60) -> None:
        super().__init__(str(retry_after_seconds))
        self.retry_after_seconds = retry_after_seconds


class GitHubConflict(GitHubError):
    """Not a fast-forward, or the branch already exists."""


class GitHubProtected(GitHubError):
    """A write to a protected branch was refused."""


class GitHubInvalid(GitHubError):
    """Any other 422."""


class GitHubTooLarge(GitHubInvalid):
    """A blob is larger than the caller allows to download."""


class GitHubUnavailable(GitHubError):
    pass


class GitHubTimeout(GitHubError):
    pass


@dataclass(frozen=True)
class RepoInfo:
    owner: str
    name: str
    private: bool
    default_branch: str
    can_push: bool
    html_url: str


@dataclass(frozen=True)
class BranchHead:
    name: str
    commit_sha: str
    tree_sha: str
    protected: bool


@dataclass(frozen=True)
class TreeChange:
    path: str
    blob_sha: str | None  # None = delete


@dataclass(frozen=True)
class PullRequest:
    number: int
    state: Literal["OPEN", "CLOSED"]
    merged: bool
    merge_commit_sha: str | None
    head_branch: str
    base_branch: str
    html_url: str


class GitHubAdapter(Protocol):
    """Bound to one owner; the token comes from A10 ``get_access_token`` on every call."""

    def viewer(self) -> str: ...

    def list_repositories(
        self, *, page: int = 1, per_page: int = 50
    ) -> tuple[list[RepoInfo], bool]: ...

    def get_repository(self, owner: str, repo: str) -> RepoInfo: ...

    def get_branch(self, owner: str, repo: str, branch: str) -> BranchHead: ...

    def get_blob_sha(self, owner: str, repo: str, ref: str, path: str) -> str | None: ...

    def get_blob(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = DEFAULT_BLOB_MAX_BYTES
    ) -> bytes: ...

    def create_blob(self, owner: str, repo: str, content: bytes) -> str: ...

    def create_tree(
        self, owner: str, repo: str, *, base_tree_sha: str, changes: Sequence[TreeChange]
    ) -> str: ...

    def create_commit(
        self, owner: str, repo: str, *, message: str, tree_sha: str, parent_sha: str
    ) -> str: ...

    def update_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None: ...

    def create_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None: ...

    def get_branch_sha(self, owner: str, repo: str, branch: str) -> str | None: ...

    def find_pull_request(
        self, owner: str, repo: str, *, head_branch: str, base_branch: str
    ) -> PullRequest | None: ...

    def create_pull_request(
        self, owner: str, repo: str, *, title: str, body: str, head_branch: str, base_branch: str
    ) -> PullRequest: ...

    def get_pull_request(self, owner: str, repo: str, number: int) -> PullRequest: ...


def git_blob_sha(content: bytes) -> str:
    """The git object id of a blob: ``sha1("blob <len>\\0" + bytes)``."""
    return hashlib.sha1(b"blob %d\0" % len(content) + content, usedforsecurity=False).hexdigest()

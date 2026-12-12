"""``RepoClient``: the only road to a GitHub repository (MODULE_CONTRACTS 17.2).

Every call of A07 goes through one object bound to one destination's ``(gh_owner, repo)``. A call
that names another repository raises ``ScopeViolation`` before the adapter is touched, and there
is no code path that sends ``force``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from apps.publish.adapters.base import (
    DEFAULT_BLOB_MAX_BYTES,
    BranchHead,
    GitHubAdapter,
    PullRequest,
    TreeChange,
)
from apps.publish.models import PublishDestination


class ScopeViolation(Exception):  # noqa: N818
    """A call named a repository other than the destination's."""


class RepoClient:
    def __init__(self, adapter: GitHubAdapter, destination: PublishDestination) -> None:
        self._adapter = adapter
        self.gh_owner = destination.gh_owner
        self.repo = destination.repo
        self.branch = destination.branch

    def call(self, method: str, owner: str, repo: str, *args: Any, **kwargs: Any) -> Any:
        """Generic adapter call; refuses a repository that is not this client's."""
        if (owner.lower(), repo.lower()) != (self.gh_owner.lower(), self.repo.lower()):
            raise ScopeViolation(f"{owner}/{repo} is outside {self.gh_owner}/{self.repo}")
        return getattr(self._adapter, method)(owner, repo, *args, **kwargs)

    def _do(self, method: str, *args: Any, **kwargs: Any) -> Any:
        return self.call(method, self.gh_owner, self.repo, *args, **kwargs)

    # --- reads -----------------------------------------------------------------------------
    def head(self, branch: str | None = None) -> BranchHead:
        result: BranchHead = self._do("get_branch", branch or self.branch)
        return result

    def blob_sha(self, ref: str, path: str) -> str | None:
        result: str | None = self._do("get_blob_sha", ref, path)
        return result

    def blob(self, sha: str, *, max_bytes: int = DEFAULT_BLOB_MAX_BYTES) -> bytes:
        result: bytes = self._do("get_blob", sha, max_bytes=max_bytes)
        return result

    def branch_sha(self, branch: str) -> str | None:
        result: str | None = self._do("get_branch_sha", branch)
        return result

    def find_pull_request(self, head_branch: str) -> PullRequest | None:
        result: PullRequest | None = self._do(
            "find_pull_request", head_branch=head_branch, base_branch=self.branch
        )
        return result

    def pull_request(self, number: int) -> PullRequest:
        result: PullRequest = self._do("get_pull_request", number)
        return result

    # --- writes (never force) --------------------------------------------------------------
    def create_blob(self, content: bytes) -> str:
        result: str = self._do("create_blob", content)
        return result

    def create_tree(self, base_tree_sha: str, changes: Sequence[TreeChange]) -> str:
        result: str = self._do("create_tree", base_tree_sha=base_tree_sha, changes=changes)
        return result

    def create_commit(self, *, message: str, tree_sha: str, parent_sha: str) -> str:
        result: str = self._do(
            "create_commit", message=message, tree_sha=tree_sha, parent_sha=parent_sha
        )
        return result

    def update_branch(self, commit_sha: str) -> None:
        self._do("update_branch", self.branch, commit_sha)

    def create_branch(self, branch: str, commit_sha: str) -> None:
        self._do("create_branch", branch, commit_sha)

    def create_pull_request(self, *, title: str, body: str, head_branch: str) -> PullRequest:
        result: PullRequest = self._do(
            "create_pull_request",
            title=title,
            body=body,
            head_branch=head_branch,
            base_branch=self.branch,
        )
        return result

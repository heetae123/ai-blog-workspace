"""The ``GITHUB_PUBLISH`` and ``GITHUB_UNPUBLISH`` executors (MODULE_CONTRACTS 17.6).

Every run starts from the remote state (``check_remote``), so a retry after a lost response, a
timeout or a crash finds out by itself whether the commit already landed: no duplicate commit and
no duplicate pull request. The executor never forces a branch update (new commits go on top of the
head it just read) and writes only the files of the approved preview or ``approved_paths``.
"""

from __future__ import annotations

import hashlib
import uuid
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.accounts.interfaces import report_connection_result
from apps.assets import interfaces as assets
from apps.jobs.interfaces import Done, JobContext, NeedsReview
from apps.posts import interfaces as posts
from apps.publish import conf, content, errors, records
from apps.publish.adapters import get_adapter
from apps.publish.adapters.base import (
    BranchHead,
    GitHubConflict,
    GitHubError,
    GitHubForbidden,
    GitHubTooLarge,
    PullRequest,
    TreeChange,
)
from apps.publish.client import RepoClient
from apps.publish.models import Publication, PublishDestination, PublishPreview
from shared.errors import AppError

MAX_ATTEMPTS = 5
MAX_ROUNDS = 3


def concurrency_key(request: Any) -> str | None:
    if request.post_id is None or not request.destination_id:
        return None
    return f"post:{request.post_id}:publish:{request.destination_id}"


class _Review(Exception):  # noqa: N818
    """Carries the ``NeedsReview`` result out of nested helpers."""

    def __init__(self, review: NeedsReview) -> None:
        super().__init__(review.reason)
        self.review = review


def _run(ctx: JobContext, work: Any) -> Done | NeedsReview:
    try:
        return work()
    except _Review as exc:
        return exc.review
    except GitHubForbidden:
        return NeedsReview(
            "PERMISSION_CHANGED",
            ("RETRY",),
            "GitHub가 접근 권한을 거부했습니다. 저장소 권한을 확인한 뒤 다시 시도해 주세요.",
            {"target": "POST_FILE", "post_id": str(ctx.request.post_id)},
        )
    except GitHubError as exc:
        raise errors.job_error(exc, ctx.owner_id, last_attempt=ctx.attempt >= MAX_ATTEMPTS) from exc


def handle_github_publish(ctx: JobContext) -> Done | NeedsReview:
    return _run(ctx, lambda: _Publish(ctx).run())


def handle_github_unpublish(ctx: JobContext) -> Done | NeedsReview:
    return _run(ctx, lambda: _Unpublish(ctx).run())


class _Base:
    def __init__(self, ctx: JobContext, destination: PublishDestination, pub: Publication) -> None:
        self.ctx = ctx
        self.dest = destination
        self.pub = pub
        self.client = RepoClient(get_adapter(ctx.owner_id), destination)

    def _commit_tree(self, head: BranchHead, changes: list[TreeChange], message: str) -> str:
        tree = self.client.create_tree(head.tree_sha, changes)
        return self.client.create_commit(message=message, tree_sha=tree, parent_sha=head.commit_sha)

    def _open_pr(
        self,
        head: BranchHead,
        base_name: str,
        changes: list[TreeChange],
        message: str,
        expected: dict[str, str | None],
        body: str,
    ) -> tuple[str, str, PullRequest]:
        """Work branch + pull request for this request (17.4 branch rules).

        The branch name is fixed per request so a retry finds its own branch and PR again. A PR on
        that name that is already merged or closed belongs to an earlier life of the same request
        (publish, unpublish, republish of the same revision): it is never reused, the work goes to
        a sibling branch suffixed with the base commit.
        """
        suffix = head.commit_sha[:7]
        candidates = [base_name, f"{base_name}-{suffix}"] + [
            f"{base_name}-{suffix}-{n}" for n in range(2, 5)
        ]
        for branch in candidates:
            existing = self.client.find_pull_request(branch)
            if existing is not None and (existing.merged or existing.state != "OPEN"):
                continue
            commit = self._ensure_pr_branch(head, branch, changes, message, expected)
            pr = existing or self.client.create_pull_request(
                title=message.splitlines()[0], body=body, head_branch=branch
            )
            return branch, commit, pr
        raise errors.branch_moved()

    def _ensure_pr_branch(
        self,
        head: BranchHead,
        branch: str,
        changes: list[TreeChange],
        message: str,
        expected: dict[str, str | None],
    ) -> str:
        """Create the work branch, or accept an existing one that already holds our result."""
        existing = self.client.branch_sha(branch)
        if existing is None:
            commit = self._commit_tree(head, changes, message)
            try:
                self.client.create_branch(branch, commit)
                return commit
            except GitHubConflict:
                existing = self.client.branch_sha(branch)
                if existing is None:
                    raise
        for path, sha in expected.items():
            if self.client.blob_sha(branch, path) != sha:
                raise errors.pr_branch_conflict()
        return existing

    def _review_details(
        self,
        *,
        operation: str,
        remote_state: str,
        remote_blob: str | None,
        head: BranchHead,
        revision: int | None,
        preview_id: uuid.UUID | None,
        new_blob: str | None,
    ) -> dict[str, Any]:
        size: int | None = None
        if remote_blob is not None:
            try:
                size = len(self.client.blob(remote_blob, max_bytes=3 * 1024 * 1024))
            except GitHubTooLarge:
                size = None
        pub = self.pub
        return {
            "target": "POST_FILE",
            "post_id": str(pub.post_id),
            "local_title": pub.title,
            "destination_id": str(self.dest.id),
            "destination_label": content.label(self.dest),
            "path": pub.path,
            "mode": self.dest.mode,
            "operation": operation,
            "job_revision": revision,
            "published_revision": pub.published_revision,
            "preview_id": str(preview_id) if preview_id else None,
            "expected_blob_sha": pub.blob_sha or None,
            "new_blob_sha": new_blob,
            "remote_state": remote_state,
            "remote_blob_sha": remote_blob,
            "remote_commit_sha": head.commit_sha,
            "remote_size_bytes": size,
        }

    def _decide_post_file(
        self,
        *,
        remote: str | None,
        new_blob: str | None,
        head: BranchHead,
        operation: str,
        revision: int | None,
        preview_id: uuid.UUID | None,
    ) -> None:
        """17.6 step 2: raise ``_Review`` when the post file differs from what we recorded."""
        recorded = self.pub.blob_sha or None
        if remote == new_blob or remote == recorded or (remote is None and recorded is None):
            return
        if recorded is None:
            reason, state, message = (
                "CONFLICT",
                "OCCUPIED",
                "발행하려는 경로에 이미 다른 파일이 있습니다. 승인한 내용으로 쓸지 정해 주세요.",
            )
        elif remote is None:
            reason, state, message = (
                "EXTERNAL_DELETED",
                "MISSING",
                "발행했던 파일이 GitHub에서 지워졌습니다. 승인한 내용으로 다시 올릴지 정해 주세요.",
            )
        else:
            reason, state, message = (
                "EXTERNAL_MODIFIED",
                "MODIFIED",
                "발행한 뒤 GitHub에서 파일이 바뀌었습니다. 승인한 내용으로 진행할지 정해 주세요.",
            )
        resolution = self.ctx.resolution
        marker = remote or "-"
        if (
            resolution is not None
            and resolution.decision == "KEEP_MINE"
            and self.pub.review_remote_blob == marker
        ):
            return
        records.save(self.pub, review_remote_blob=marker, remote_state=state)
        raise _Review(
            NeedsReview(
                reason,  # type: ignore[arg-type]
                ("KEEP_MINE",),
                message,
                self._review_details(
                    operation=operation,
                    remote_state=state,
                    remote_blob=remote,
                    head=head,
                    revision=revision,
                    preview_id=preview_id,
                    new_blob=new_blob,
                ),
            )
        )

    def _report_ok(self) -> None:
        report_connection_result(self.ctx.owner_id, "GITHUB", "OK")


class _Publish(_Base):
    def __init__(self, ctx: JobContext) -> None:
        request = ctx.request
        assert request.post_id is not None and request.revision is not None
        candidates = PublishPreview.objects.select_related("destination").filter(
            owner_id=ctx.owner_id,
            post_id=request.post_id,
            destination_id=uuid.UUID(str(request.destination_id)),
            revision=request.revision,
            preview_hash=request.approved_preview_hash,
        )
        # Several previews can share a hash (17.4): the one intake bound to this job, else newest.
        preview = (
            candidates.filter(job_id=ctx.job_id).first()
            or candidates.order_by("-created_at", "-id").first()
        )
        if preview is None or not preview.markdown_bytes:
            raise errors.preview_stale("NOT_FOUND")
        self.preview = preview
        self.markdown = bytes(preview.markdown_bytes)
        post_entry = next(f for f in preview.files if f["kind"] == "POST")
        if hashlib.sha256(self.markdown).hexdigest() != post_entry["sha256"]:
            raise errors.preview_stale("NOT_FOUND")
        self._ensure_still_current(ctx, preview)
        if preview.job_id != ctx.job_id:
            PublishPreview.objects.filter(pk=preview.pk).update(job_id=ctx.job_id)
        pub = Publication.objects.select_related("destination").get(
            post_id=request.post_id, destination=preview.destination
        )
        super().__init__(ctx, preview.destination, pub)
        self.expected: dict[str, str | None] = {f["path"]: f["blob_sha"] for f in preview.files}
        self.files = {f["path"]: f for f in preview.files}
        ctx.checkpoint("load_preview", {"preview_id": str(preview.id)})

    @staticmethod
    def _ensure_still_current(ctx: JobContext, preview: PublishPreview) -> None:
        """Re-check at execution what intake checked (a retry never passes intake again).

        An older job must never overwrite what a newer publish request already put on the branch
        (A07-R04: the approved bytes of an *unsuperseded* job still go up after later edits).
        """
        request = ctx.request
        assert request.post_id is not None
        post = posts.authorized_post(ctx.owner_id, request.post_id, allow_trashed=True)
        if post.trashed:
            raise AppError("A03_POST_TRASHED", 409, "휴지통에 있는 글은 발행할 수 없습니다.", False)
        destination = preview.destination
        if not destination.active or preview.mode != destination.mode:
            raise errors.preview_stale("DESTINATION_CHANGED")
        pub = Publication.objects.filter(post_id=request.post_id, destination=destination).first()
        superseded = pub is not None and (
            (pub.revision or 0) > (request.revision or 0)
            or (pub.published_revision or 0) > (request.revision or 0)
        )
        if superseded:
            raise errors.preview_stale("REVISION_CHANGED")

    def run(self) -> Done:
        ctx, preview, client = self.ctx, self.preview, self.client
        message = content.commit_message(self.pub.title, preview.revision, preview.post_id)
        applied, commit_sha, pr = False, "", None
        for _ in range(MAX_ROUNDS):
            ctx.set_step("check_remote")
            head = client.head()
            remote = {p: client.blob_sha(head.commit_sha, p) for p in self.expected}
            self._decide_post_file(
                remote=remote[preview.path],
                new_blob=self.expected[preview.path],
                head=head,
                operation="PUBLISH",
                revision=preview.revision,
                preview_id=preview.id,
            )
            ctx.checkpoint("check_remote", {"head": head.commit_sha})
            changed = [p for p in self.expected if remote[p] != self.expected[p]]
            if not changed:
                applied, commit_sha = True, head.commit_sha
                break
            self._upload(changed)
            ctx.check_cancelled()
            changes = [TreeChange(p, self.expected[p]) for p in changed]
            if preview.mode == "DIRECT":
                try:
                    commit_sha = self._commit_tree(head, changes, message)
                    client.update_branch(commit_sha)
                except GitHubConflict:
                    continue  # the branch moved: read it again and rebuild on top of it
                ctx.checkpoint("commit", {"commit_sha": commit_sha, "base": head.commit_sha})
                break
            branch, commit_sha, pr = self._open_pr(
                head,
                content.pr_branch_publish(preview.post_id, preview.revision, preview.preview_hash),
                changes,
                message,
                self.expected,
                content.pr_body(preview.path, sorted(self.expected)),
            )
            if pr.merged:
                continue  # merged already: the next round finds our blobs on the branch
            ctx.checkpoint(
                "commit", {"commit_sha": commit_sha, "pr_branch": branch, "pr_number": pr.number}
            )
            break
        else:
            raise errors.branch_moved()
        self._verify(applied or pr is None, pr)
        return self._record(applied, commit_sha, pr)

    def _upload(self, changed: list[str]) -> None:
        self.ctx.set_step("upload_blobs")
        for path in changed:
            if path == self.preview.path:
                data = self.markdown
            else:
                entry = self.files[path]
                data = assets.read_asset_bytes(
                    self.ctx.owner_id,
                    uuid.UUID(entry["asset_id"]),
                    max_bytes=conf.asset_max_bytes(),
                )
                if hashlib.sha256(data).hexdigest() != entry["sha256"]:
                    raise errors.preview_stale("ASSETS_CHANGED")
            sha = self.client.create_blob(data)
            if sha != self.expected[path]:
                raise errors.verify_mismatch()
        self.ctx.checkpoint("upload_blobs", {"count": len(changed)})

    def _verify(self, on_branch: bool, pr: PullRequest | None) -> None:
        self.ctx.set_step("verify")
        client = self.client
        if on_branch:
            for path, sha in self.expected.items():
                if client.blob_sha(self.dest.branch, path) != sha:
                    raise errors.verify_mismatch()
        else:
            assert pr is not None
            current = client.pull_request(pr.number)
            if current.state != "OPEN" and not current.merged:
                raise errors.verify_mismatch()
        self.ctx.checkpoint("verify", {"ok": True})

    def _record(self, applied: bool, commit_sha: str, pr: PullRequest | None) -> Done:
        ctx, preview = self.ctx, self.preview
        self.ctx.set_step("record")
        now = timezone.now()
        with transaction.atomic():
            pub = Publication.objects.select_for_update().get(pk=self.pub.pk)
            common: dict[str, Any] = {
                "path": preview.path,
                "mode": preview.mode,
                "operation": "PUBLISH",
                "last_checked_at": now,
                "last_job_id": ctx.job_id,
                "review_remote_blob": "",
                "pending_preview_id": None,
            }
            if pr is not None and not applied:
                records.save(
                    pub,
                    state="PR_OPEN",
                    pr_number=pr.number,
                    pr_branch=pr.head_branch,
                    pr_state="OPEN",
                    pending_files=list(preview.files),
                    **common,
                )
                records.add_event(
                    pub,
                    "PR_OPENED",
                    operation="PUBLISH",
                    commit_sha=commit_sha,
                    pr_number=pr.number,
                    job_id=ctx.job_id,
                )
            else:
                records.save(
                    pub,
                    state="PUBLISHED",
                    published_revision=preview.revision,
                    revision=preview.revision,
                    content_hash=preview.content_hash,
                    blob_sha=self.expected[preview.path] or "",
                    commit_sha=commit_sha,
                    assets=records.asset_entries(preview.files),
                    pending_files=[],
                    remote_state="IN_SYNC",
                    **common,
                )
                records.add_event(
                    pub, "PUBLISHED", operation="PUBLISH", commit_sha=commit_sha, job_id=ctx.job_id
                )
                records.recompute_published_revision(ctx.owner_id, pub.post_id)
        ctx.checkpoint("record", {"state": pub.state})
        self._report_ok()
        return Done(
            {
                "post_id": str(pub.post_id),
                "revision": preview.revision,
                "destination_id": str(self.dest.id),
                "path": preview.path,
                "state": pub.state,
                "commit_sha": commit_sha,
                "pr_number": pr.number if pr is not None else None,
            }
        )


class _Unpublish(_Base):
    def __init__(self, ctx: JobContext) -> None:
        request = ctx.request
        assert request.post_id is not None
        pub = Publication.objects.select_related("destination").get(
            owner_id=ctx.owner_id,
            post_id=request.post_id,
            destination_id=uuid.UUID(str(request.destination_id)),
        )
        super().__init__(ctx, pub.destination, pub)
        # Intake approved these paths, but another post may have started to need an asset since
        # (AUD-11): recompute now and keep whatever is still referenced.
        shared = records.other_branch_asset_paths(pub)
        approved = set(request.approved_paths)
        self.kept = sorted(p for p in approved if p != pub.path and p in shared)
        self.paths = sorted(approved - set(self.kept))

    def run(self) -> Done:
        ctx, client, pub = self.ctx, self.client, self.pub
        message = content.unpublish_message(pub.title, pub.post_id)
        commit_sha, pr = "", None
        for _ in range(MAX_ROUNDS):
            ctx.set_step("check_remote")
            head = client.head()
            remote = {p: client.blob_sha(head.commit_sha, p) for p in self.paths}
            self._decide_post_file(
                remote=remote.get(pub.path),
                new_blob=None,
                head=head,
                operation="UNPUBLISH",
                revision=None,
                preview_id=None,
            )
            ctx.checkpoint("check_remote", {"head": head.commit_sha})
            present = [p for p in self.paths if remote[p] is not None]
            if not present:
                commit_sha = head.commit_sha
                break
            ctx.check_cancelled()
            changes = [TreeChange(p, None) for p in present]
            if self.dest.mode == "DIRECT":
                try:
                    commit_sha = self._commit_tree(head, changes, message)
                    client.update_branch(commit_sha)
                except GitHubConflict:
                    continue
                ctx.checkpoint("commit", {"commit_sha": commit_sha, "base": head.commit_sha})
                break
            branch, commit_sha, pr = self._open_pr(
                head,
                content.pr_branch_unpublish(pub.post_id, self.paths),
                changes,
                message,
                {p: None for p in present},
                content.pr_body(pub.path, self.paths, unpublish=True),
            )
            if pr.merged:
                continue
            ctx.checkpoint(
                "commit", {"commit_sha": commit_sha, "pr_branch": branch, "pr_number": pr.number}
            )
            break
        else:
            raise errors.branch_moved()
        self._verify(pr)
        return self._record(commit_sha, pr)

    def _verify(self, pr: PullRequest | None) -> None:
        self.ctx.set_step("verify")
        if pr is None:
            for path in self.paths:
                if self.client.blob_sha(self.dest.branch, path) is not None:
                    raise errors.verify_mismatch()
        else:
            current = self.client.pull_request(pr.number)
            if current.state != "OPEN" and not current.merged:
                raise errors.verify_mismatch()
        self.ctx.checkpoint("verify", {"ok": True})

    def _record(self, commit_sha: str, pr: PullRequest | None) -> Done:
        ctx = self.ctx
        ctx.set_step("record")
        common: dict[str, Any] = {
            "operation": "UNPUBLISH",
            "mode": self.dest.mode,
            "last_checked_at": timezone.now(),
            "last_job_id": ctx.job_id,
            "review_remote_blob": "",
        }
        with transaction.atomic():
            pub = Publication.objects.select_for_update().get(pk=self.pub.pk)
            if pr is not None:
                records.save(
                    pub,
                    state="PR_OPEN",
                    pr_number=pr.number,
                    pr_branch=pr.head_branch,
                    pr_state="OPEN",
                    pending_files=[{"path": p} for p in self.paths],
                    **common,
                )
                records.add_event(
                    pub,
                    "PR_OPENED",
                    operation="UNPUBLISH",
                    commit_sha=commit_sha,
                    pr_number=pr.number,
                    job_id=ctx.job_id,
                )
            else:
                records.save(
                    pub,
                    state="UNPUBLISHED",
                    published_revision=None,
                    blob_sha="",
                    assets=[],
                    pending_files=[],
                    commit_sha=commit_sha,
                    remote_state="IN_SYNC",
                    **common,
                )
                records.add_event(
                    pub,
                    "UNPUBLISHED",
                    operation="UNPUBLISH",
                    commit_sha=commit_sha,
                    job_id=ctx.job_id,
                )
                records.recompute_published_revision(ctx.owner_id, pub.post_id)
        ctx.checkpoint("record", {"state": pub.state})
        self._report_ok()
        return Done(
            {
                "post_id": str(pub.post_id),
                "destination_id": str(self.dest.id),
                "path": pub.path,
                "state": pub.state,
                "commit_sha": commit_sha,
                "pr_number": pr.number if pr is not None else None,
                "kept_paths": self.kept,
            }
        )

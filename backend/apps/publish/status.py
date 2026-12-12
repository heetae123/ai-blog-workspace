"""Publication status, refresh, summary, history and the remote file (17.7)."""

from __future__ import annotations

import uuid
from typing import Any

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.accounts.interfaces import connection_status, report_connection_result
from apps.jobs import interfaces as jobs
from apps.posts import interfaces as posts
from apps.publish import content, errors, records
from apps.publish.adapters import get_adapter
from apps.publish.adapters.base import GitHubError, GitHubTooLarge
from apps.publish.client import RepoClient
from apps.publish.dto import (
    PublishStatusView,
    PublishSummaryView,
    destination_dict,
    event_dict,
    iso,
)
from apps.publish.models import Publication, PublishDestination, PublishEvent
from apps.publish.previews import active_destination
from shared.errors import AppError

_PUBLISH_KINDS: tuple[jobs.JobKind, ...] = ("GITHUB_PUBLISH", "GITHUB_UNPUBLISH")


def connection_label(owner_id: uuid.UUID) -> str:
    return connection_status(owner_id, "GITHUB").status


# --- status ------------------------------------------------------------------------------------


def reconcile_with_job(pub: Publication) -> Publication:
    """Make an in-flight record agree with the real job state (cancel, kill, retention)."""
    if pub.state not in ("PUBLISHING", "REVIEW_REQUIRED") or pub.last_job_id is None:
        return pub
    try:
        state = jobs.get_job(pub.last_job_id, actor_id=pub.owner_id).state
    except AppError:
        state = "FAILED"  # the job is gone: nothing is running any more
    if state == "FAILED":
        records.save(pub, state="FAILED")
    elif state == "CANCELLED":
        records.save(
            pub,
            state=pub.prev_state or "NOT_PUBLISHED",
            operation=pub.prev_operation or None,
            pending_preview_id=None,
        )
    elif state == "REVIEW_REQUIRED" and pub.state != "REVIEW_REQUIRED":
        records.save(pub, state="REVIEW_REQUIRED")
    elif state in ("PENDING", "RUNNING", "RETRYING") and pub.state != "PUBLISHING":
        records.save(pub, state="PUBLISHING")
    return pub


def _post_info(owner_id: uuid.UUID, post_id: uuid.UUID) -> posts.PostSummary | None:
    found = posts.list_post_summaries(owner_id, post_ids=[post_id], include_trashed=True)
    return found[0] if found else None


def _view(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    pub: Publication | None,
    destination: PublishDestination | None,
    post: posts.PostSummary | None,
) -> PublishStatusView:
    others = (
        Publication.objects.filter(owner_id=owner_id, post_id=post_id)
        .exclude(destination=destination)
        .values_list("destination_id", flat=True)
        if destination is not None
        else Publication.objects.filter(owner_id=owner_id, post_id=post_id).values_list(
            "destination_id", flat=True
        )
    )
    title = post.title if post is not None else (pub.title if pub is not None else "")
    if pub is None or destination is None or pub.state == "NOT_PUBLISHED":
        return PublishStatusView(
            post_id=post_id,
            title=title,
            post_exists=post is not None,
            destination_id=destination.id if destination is not None else None,
            state="NOT_PUBLISHED",
            operation=None,
            revision=None,
            published_revision=None,
            outdated=False,
            path=None,
            file_url=None,
            commit_sha=None,
            pr_number=None,
            pr_url=None,
            pr_state=None,
            job_id=None,
            remote_state="UNKNOWN",
            last_checked_at=None,
            version_preserved=None,
            removable_paths=(),
            other_destination_ids=tuple(others),
            updated_at=None,
        )
    published = pub.published_revision
    return PublishStatusView(
        post_id=post_id,
        title=title,
        post_exists=post is not None,
        destination_id=destination.id,
        state=pub.state,
        operation=pub.operation,
        revision=pub.revision,
        published_revision=published,
        outdated=post is not None and published is not None and post.revision > published,
        path=pub.path or None,
        file_url=content.file_url(destination, pub.path) if pub.path else None,
        commit_sha=pub.commit_sha or None,
        pr_number=pub.pr_number,
        pr_url=content.pr_url(destination, pub.pr_number),
        pr_state=pub.pr_state or None,
        job_id=pub.last_job_id,
        remote_state=pub.remote_state,
        last_checked_at=pub.last_checked_at,
        version_preserved=pub.version_preserved,
        removable_paths=tuple(records.removable_paths(pub)),
        other_destination_ids=tuple(others),
        updated_at=pub.updated_at,
    )


def _owned_destination(owner_id: uuid.UUID, destination_id: uuid.UUID) -> PublishDestination:
    dest = PublishDestination.objects.filter(owner_id=owner_id, id=destination_id).first()
    if dest is None:
        raise errors.not_found()
    return dest


def _pick_destination(
    owner_id: uuid.UUID, post_id: uuid.UUID, destination_id: uuid.UUID | None
) -> tuple[PublishDestination | None, Publication | None]:
    if destination_id is not None:
        dest = _owned_destination(owner_id, destination_id)
        pub = (
            Publication.objects.select_related("destination")
            .filter(owner_id=owner_id, post_id=post_id, destination=dest)
            .first()
        )
        return dest, pub
    latest = (
        Publication.objects.select_related("destination")
        .filter(owner_id=owner_id, post_id=post_id)
        .order_by("-updated_at", "-id")
        .first()
    )
    if latest is not None:
        return latest.destination, latest
    return active_destination(owner_id), None


def publish_status(
    owner_id: uuid.UUID, post_id: uuid.UUID, destination_id: uuid.UUID | None = None
) -> PublishStatusView:
    post = _post_info(owner_id, post_id)
    dest, pub = _pick_destination(owner_id, post_id, destination_id)
    if post is None and not Publication.objects.filter(owner_id=owner_id, post_id=post_id).exists():
        raise errors.not_found()
    if pub is not None:
        pub = reconcile_with_job(pub)
    return _view(owner_id, post_id, pub, dest, post)


def post_publications(owner_id: uuid.UUID, post_id: uuid.UUID) -> list[PublishStatusView]:
    post = _post_info(owner_id, post_id)
    rows = Publication.objects.select_related("destination").filter(
        owner_id=owner_id, post_id=post_id
    )
    return [
        _view(owner_id, post_id, reconcile_with_job(p), p.destination, post)
        for p in rows.order_by("-updated_at", "-id")
    ]


def has_active_publish_job(owner_id: uuid.UUID, post_id: uuid.UUID) -> bool:
    return bool(jobs.list_active_jobs(owner_id, post_id=post_id, kinds=["GITHUB_PUBLISH"]))


# --- refresh -----------------------------------------------------------------------------------


def refresh(
    owner_id: uuid.UUID, post_id: uuid.UUID, destination_id: uuid.UUID | None
) -> PublishStatusView:
    dest, pub = _pick_destination(owner_id, post_id, destination_id)
    post = _post_info(owner_id, post_id)
    if pub is None or dest is None:
        if (
            post is None
            and not Publication.objects.filter(owner_id=owner_id, post_id=post_id).exists()
        ):
            raise errors.not_found()
        raise errors.not_published()
    pub = reconcile_with_job(pub)
    active = [
        j
        for j in jobs.list_active_jobs(owner_id, post_id=post_id, kinds=list(_PUBLISH_KINDS))
        if j.destination_id == str(dest.id)
    ]
    if active:
        raise errors.operation_active(active[0].id)
    client = RepoClient(get_adapter(owner_id), dest)
    try:
        with transaction.atomic():
            locked = Publication.objects.select_for_update().get(pk=pub.pk)
            _reconcile_remote(client, dest, locked)
    except GitHubError as exc:
        raise errors.http_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GITHUB", "OK")
    return _view(owner_id, post_id, Publication.objects.get(pk=pub.pk), dest, post)


def _reconcile_remote(client: RepoClient, dest: PublishDestination, pub: Publication) -> None:
    now = timezone.now()
    if pub.state == "PR_OPEN" and pub.pr_number:
        _reconcile_pr(client, pub, now)
    elif pub.state == "PUBLISHED" and pub.blob_sha:
        head = client.head()
        remote = client.blob_sha(head.commit_sha, pub.path)
        if remote is None:
            records.save(
                pub,
                state="UNPUBLISHED",
                remote_state="MISSING",
                published_revision=None,
                blob_sha="",
                assets=[],
                last_checked_at=now,
            )
            records.add_event(
                pub, "EXTERNAL_REMOVED", operation="PUBLISH", commit_sha=head.commit_sha
            )
            records.recompute_published_revision(pub.owner_id, pub.post_id)
        elif remote != pub.blob_sha:
            if pub.remote_state != "MODIFIED":
                records.add_event(
                    pub, "EXTERNAL_MODIFIED", operation="PUBLISH", commit_sha=head.commit_sha
                )
            records.save(pub, remote_state="MODIFIED", last_checked_at=now)
        else:
            records.save(pub, remote_state="IN_SYNC", last_checked_at=now)
    else:
        records.save(pub, last_checked_at=now)


def _reconcile_pr(client: RepoClient, pub: Publication, now: Any) -> None:
    assert pub.pr_number is not None
    pr = client.pull_request(pub.pr_number)
    if pr.state == "OPEN":
        records.save(pub, last_checked_at=now, pr_state="OPEN")
        return
    if not pr.merged:
        records.save(pub, state="PR_CLOSED", pr_state="CLOSED", last_checked_at=now)
        records.add_event(
            pub, "PR_CLOSED", pr_number=pub.pr_number, commit_sha=pub.commit_sha or None
        )
        return
    head = client.head()
    commit = pr.merge_commit_sha or head.commit_sha
    operation = pub.operation or "PUBLISH"
    if operation == "UNPUBLISH":
        paths = [f["path"] for f in pub.pending_files]
        gone = all(client.blob_sha(head.commit_sha, p) is None for p in paths)
        if gone:
            records.save(
                pub,
                state="UNPUBLISHED",
                pr_state="MERGED",
                published_revision=None,
                blob_sha="",
                assets=[],
                pending_files=[],
                commit_sha=commit,
                remote_state="IN_SYNC",
                last_checked_at=now,
            )
            records.add_event(pub, "PR_MERGED", pr_number=pub.pr_number, commit_sha=commit)
        else:
            records.save(
                pub,
                state="PUBLISHED",
                pr_state="MERGED",
                remote_state="MODIFIED",
                last_checked_at=now,
            )
            records.add_event(pub, "PR_MERGED", pr_number=pub.pr_number, commit_sha=commit)
            records.add_event(pub, "EXTERNAL_MODIFIED", commit_sha=commit)
        records.recompute_published_revision(pub.owner_id, pub.post_id)
        return
    post_entry = next((f for f in pub.pending_files if f["kind"] == "POST"), None)
    expected = post_entry["blob_sha"] if post_entry else ""
    remote = client.blob_sha(head.commit_sha, pub.path)
    common: dict[str, Any] = {
        "pr_state": "MERGED",
        "commit_sha": commit,
        "last_checked_at": now,
        "pending_files": [],
    }
    if remote is None:
        records.save(
            pub,
            state="UNPUBLISHED",
            remote_state="MISSING",
            published_revision=None,
            blob_sha="",
            assets=[],
            **common,
        )
        records.add_event(pub, "PR_MERGED", pr_number=pub.pr_number, commit_sha=commit)
        records.add_event(pub, "EXTERNAL_REMOVED", commit_sha=commit)
    else:
        records.save(
            pub,
            state="PUBLISHED",
            published_revision=pub.revision,
            content_hash=pub.content_hash,
            blob_sha=expected,
            assets=records.asset_entries(pub.pending_files),
            remote_state="IN_SYNC" if remote == expected else "MODIFIED",
            **common,
        )
        records.add_event(pub, "PR_MERGED", pr_number=pub.pr_number, commit_sha=commit)
        if remote != expected:
            records.add_event(pub, "EXTERNAL_MODIFIED", commit_sha=commit)
    records.recompute_published_revision(pub.owner_id, pub.post_id)


# --- remote file -------------------------------------------------------------------------------


def remote_file(
    owner_id: uuid.UUID, post_id: uuid.UUID, destination_id: uuid.UUID | None
) -> dict[str, Any]:
    dest, pub = _pick_destination(owner_id, post_id, destination_id)
    if pub is None or dest is None or not pub.path:
        if (
            _post_info(owner_id, post_id) is None
            and not Publication.objects.filter(owner_id=owner_id, post_id=post_id).exists()
        ):
            raise errors.not_found()
        raise errors.not_published()
    client = RepoClient(get_adapter(owner_id), dest)
    state, sha, size, text = "MISSING", None, None, None
    try:
        head = client.head()
        sha = client.blob_sha(head.commit_sha, pub.path)
        if sha is not None:
            try:
                data = client.blob(sha, max_bytes=3 * 1024 * 1024)
            except GitHubTooLarge:
                state = "UNREADABLE"
            else:
                size = len(data)
                try:
                    text = data.decode("utf-8")
                    state = "PRESENT"
                except UnicodeDecodeError:
                    state = "UNREADABLE"
    except GitHubError as exc:
        raise errors.http_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GITHUB", "OK")
    return {
        "post_id": str(post_id),
        "destination_id": str(dest.id),
        "path": pub.path,
        "state": state,
        "blob_sha": sha,
        "size_bytes": size,
        "content": text,
        "matches_published": (sha == pub.blob_sha) if sha is not None and pub.blob_sha else None,
        "branch_commit_sha": head.commit_sha,
        "file_url": content.file_url(dest, pub.path),
        "fetched_at": iso(timezone.now()),
    }


# --- summary and history -----------------------------------------------------------------------

_COUNT_STATES = {
    "PR_OPEN": "pr_open",
    "PR_CLOSED": "pr_closed",
    "PUBLISHING": "publishing",
    "FAILED": "failed",
    "REVIEW_REQUIRED": "review_required",
    "UNPUBLISHED": "unpublished",
}


def publish_summary(owner_id: uuid.UUID) -> PublishSummaryView:
    dest = active_destination(owner_id)
    counts = {
        "published_current": 0,
        "published_outdated": 0,
        "pr_open": 0,
        "pr_closed": 0,
        "publishing": 0,
        "failed": 0,
        "review_required": 0,
        "unpublished": 0,
    }
    if dest is not None:
        rows = list(Publication.objects.filter(owner_id=owner_id, destination=dest))
        published = [r for r in rows if r.state == "PUBLISHED"]
        revisions = {
            s.id: s.revision
            for s in posts.list_post_summaries(
                owner_id, post_ids=[r.post_id for r in published], include_trashed=True
            )
        }
        for row in rows:
            if row.state in _COUNT_STATES:
                counts[_COUNT_STATES[row.state]] += 1
            elif row.state == "PUBLISHED" and row.post_id in revisions:
                current = revisions[row.post_id] == row.published_revision
                counts["published_current" if current else "published_outdated"] += 1
    recent = list(
        PublishEvent.objects.select_related("destination")
        .filter(owner_id=owner_id)
        .order_by("-created_at", "-id")[:5]
    )
    return PublishSummaryView(
        connection_status=connection_label(owner_id),
        destination=destination_dict(dest) if dest is not None else None,
        counts=counts,
        recent=tuple(event_dict(e) for e in recent),
    )


def history(
    owner_id: uuid.UUID,
    *,
    limit: int,
    cursor: str | None,
    post_id: uuid.UUID | None,
    destination_id: uuid.UUID | None,
) -> dict[str, Any]:
    qs = PublishEvent.objects.select_related("destination").filter(owner_id=owner_id)
    if post_id is not None:
        qs = qs.filter(post_id=post_id)
    if destination_id is not None:
        qs = qs.filter(destination_id=destination_id)
    if cursor:
        try:
            created, ident = content.decode_cursor(cursor)
        except (ValueError, UnicodeDecodeError) as exc:
            raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
        qs = qs.filter(Q(created_at__lt=created) | Q(created_at=created, id__lt=ident))
    rows = list(qs.order_by("-created_at", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = (
        content.encode_cursor(page[-1].created_at, page[-1].id) if len(rows) > limit else None
    )
    return {"items": [event_dict(e) for e in page], "next_cursor": next_cursor}

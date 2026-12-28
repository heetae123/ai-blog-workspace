"""A09-R06: the permanent delete end to end (HTTP + real worker + fake Drive and GitHub)."""
# ruff: noqa: F811 (pytest fixtures are imported from orch_support)

from __future__ import annotations

import ast
import uuid
from pathlib import Path
from typing import Any

from apps.ask.models import Conversation, Turn
from apps.assets.models import Asset
from apps.drive.adapters import fake_drive
from apps.drive.models import DrivePostFile, DriveVersion
from apps.graph.models import Relation
from apps.posts.models import Post
from apps.publish.models import Publication
from tests.a03.helpers import create_post, doc_of, save
from tests.a07.helpers import repo_files
from tests.a09.orch_support import (  # noqa: F401
    Api,
    _db,
    _ports,
    api,
    delete_request,
    finish_delete,
    full_post,
    gh,
    isolated_registry,
    job_json,
    other_api,
    other_user,
    plan_of,
    pytestmark,
    run_jobs,
    submit,
    trash,
    user,
)
from tests.helpers import assert_error_body, assert_matches


def test_a09_r06_basic_flow_removes_everything_and_keeps_the_publication(
    gh: Api, user: Any
) -> None:
    post = full_post(gh, user)
    trash(gh, post)
    plan = plan_of(gh, post)
    assert plan["trashed"] and plan["blockers"] == [] and plan["resume"] is False
    assert plan["drive"]["files"] == "PRESENT" and plan["drive"]["connection_status"] == "CONNECTED"
    assert plan["drive"]["version_count"] >= 1  # the PUBLISHED version
    assert plan["counts"]["relations"] == 1 and plan["counts"]["reference_links"] == 2
    assert plan["counts"]["exclusive_assets"] == 1 and plan["counts"]["asset_usages"] == 2
    assert len(plan["publications"]) == 1 and plan["publications"][0]["removable_paths"]
    assert plan["confirm_token"] and len(plan["confirm_token"]) >= 32 and plan["expires_at"]

    folder = DrivePostFile.objects.get(post_id=post["id"]).post_folder_id or ""
    versions = DriveVersion.objects.filter(post_id=post["id"]).count()
    files_before = repo_files(user)

    # a kept conversation (A13) with an answer that was written from this post
    source = {"post_id": post["id"], "cited": True, "text": "from the post"}
    talk = Conversation.objects.create(owner=user, title="?")
    answer = {"text": "from the post [1]", "sources": [source]}
    turn = Turn.objects.create(id=uuid.uuid4(), conversation=talk, question="?", answer=answer)

    body = delete_request(post, plan)
    job = submit(gh, body)
    assert job["kind"] == "POST_DELETE" and "confirm_token" not in job
    run_jobs()
    done = job_json(gh, job["id"])
    assert done["state"] == "SUCCESS"
    assert [s["name"] for s in done["steps"]] == [
        "mark",
        "precheck",
        "commit_point",
        "drive_trash",
        "purge_local",
        "finalize",
    ]
    # post rows and everything hanging off them
    assert not Post.objects.filter(id=post["id"]).exists()
    assert gh.get(f"/api/v1/posts/{post['id']}").status_code == 404
    assert Relation.objects.count() == 0
    turn.refresh_from_db()
    assert turn.answer is None and turn.forgotten
    # Drive: the folder is in the trash and A05 forgot the post
    assert not DrivePostFile.objects.filter(post_id=post["id"]).exists()
    assert not DriveVersion.objects.filter(post_id=post["id"]).exists()
    meta = fake_drive.get_meta(user.pk, folder)
    assert meta is not None and meta["trashed"] is True
    # assets stay (shared and exclusive), usage and reference links are gone
    assert Asset.objects.filter(owner_id=user.pk).count() == 2
    exclusive = gh.get(f"/api/v1/assets/{post['exclusive_asset']}/usage")
    assert exclusive.status_code == 200
    assert assert_matches(exclusive, "AssetUsage.json")["posts"] == []
    # GitHub publication untouched
    assert repo_files(user) == files_before
    assert Publication.objects.filter(post_id=post["id"]).count() == 1
    summary = _summary(done)
    assert summary["post_id"] == post["id"] and summary["drive"] == "TRASHED"
    assert summary["versions_trashed"] == versions
    assert summary["asset_usages_released"] == 2 and summary["reference_links_released"] == 2
    assert summary["relations_deleted"] == 1 and summary["publications_kept"] == 1
    assert summary["previews_deleted"] >= 0
    # the confirmation row is gone and a replay of the token cannot run again
    assert submit(gh, body)["id"] == job["id"]  # same idempotency_key: the existing Job
    assert_error_body(  # a new key with the used token: the post is gone
        gh.post("/api/v1/jobs", delete_request(post, plan)), "NOT_FOUND", 404
    )


def _summary(job: dict[str, Any]) -> dict[str, Any]:
    from apps.jobs.models import Job

    row = Job.objects.get(id=job["id"])
    assert row.result_summary is not None
    return dict(row.result_summary)


def test_a09_r06_registration_follows_the_contract() -> None:
    from apps.jobs import interfaces as jobs
    from apps.jobs.orchestration.registration import register

    register()  # ready() may run twice: no error, no second registration
    reg = jobs.get_registration("POST_DELETE")
    assert reg is not None
    assert reg.client_requestable and not reg.supersede_pending and reg.max_attempts == 5
    request = jobs.JobRequestData(
        kind="POST_DELETE", idempotency_key=uuid.uuid4(), post_id=uuid.UUID(int=7), revision=1
    )
    assert reg.concurrency_key is not None
    assert reg.concurrency_key(request) == f"post:{uuid.UUID(int=7)}:drive"
    assert sum(1 for fn in jobs.registered_listeners() if fn.__name__ == "on_job_event") >= 1


def test_a09_r06_core_files_do_not_import_other_apps_or_orchestration() -> None:
    """19.1: outside ``orchestration/`` the jobs app imports no other app; the two wiring points
    are the only references to the package."""
    root = Path(__file__).resolve().parents[2] / "apps" / "jobs"
    offenders: list[str] = []
    for path in root.rglob("*.py"):
        rel = path.relative_to(root)
        if rel.parts[0] in ("orchestration", "migrations"):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            names: list[str] = []
            if isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            elif isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            for name in names:
                if name.startswith("apps.") and not name.startswith("apps.jobs"):
                    offenders.append(f"{rel}: {name}")
                if name.startswith("apps.jobs.orchestration") and str(rel) not in (
                    "apps.py",
                    "urls.py",
                ):
                    offenders.append(f"{rel}: {name}")
    assert offenders == []


def test_a09_r06_modules_do_not_import_the_orchestration_package() -> None:
    apps = Path(__file__).resolve().parents[2] / "apps"
    hits = [
        str(p.relative_to(apps))
        for name in ("posts", "drive", "assets", "publish", "graph")
        for p in (apps / name).rglob("*.py")
        if "apps.jobs.orchestration" in p.read_text(encoding="utf-8")
    ]
    assert hits == []


def test_a09_r06_unpublished_unsynced_post_without_drive_files_is_deleted(gh: Api) -> None:
    """A post that never reached Drive or GitHub: drive NONE, nothing to trash."""
    post = create_post(gh, "로컬만")
    save(gh, post, doc_of("본문"))
    trash(gh, post)
    plan = plan_of(gh, post)
    assert plan["drive"]["files"] == "NONE" and plan["publications"] == []
    job = submit(gh, delete_request(post, plan))
    run_jobs()
    assert job_json(gh, job["id"])["state"] == "SUCCESS"
    summary = _summary(job_json(gh, job["id"]))
    assert summary["drive"] == "NONE" and summary["publications_kept"] == 0
    assert not Post.objects.filter(id=post["id"]).exists()

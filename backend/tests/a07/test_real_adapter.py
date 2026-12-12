"""A07-R05 (mocked HTTP): the real GitHub REST adapter's requests, bodies and error mapping.

Nothing here talks to GitHub; a recording transport (and, for the urllib layer, a loopback
server) stands in. Whether the real service accepts these calls (OAuth App token with ``repo``
scope, protected-branch answers, rate-limit header combinations, base64 blob limits) needs a real
account and stays recorded as unverified (17.10).
"""

from __future__ import annotations

import base64
import json
import threading
import urllib.parse
from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from django.core.exceptions import ImproperlyConfigured

from apps.publish.adapters import get_adapter
from apps.publish.adapters.base import (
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
    TreeChange,
    git_blob_sha,
)
from apps.publish.adapters.fake_github import FakeGitHubAdapter
from apps.publish.adapters.github_api import (
    GitHubApiAdapter,
    HttpResponse,
    TransportError,
    TransportTimeout,
    UrllibTransport,
)

TOKEN = "gho_super-secret-token"
REPO = {
    "name": "blog",
    "private": True,
    "default_branch": "main",
    "html_url": "https://github.com/tester/blog",
    "owner": {"login": "tester"},
    "permissions": {"push": True},
}


class Recorder:
    def __init__(self, *responses: Any) -> None:
        self.responses = list(responses)
        self.requests: list[dict[str, Any]] = []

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
        self.requests.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers),
                "json": json.loads(body) if body else None,
                "timeout": timeout,
            }
        )
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def ok(body: Any, status: int = 200, **headers: str) -> HttpResponse:
    raw = body if isinstance(body, bytes) else json.dumps(body).encode()
    return HttpResponse(status, {k.lower().replace("_", "-"): v for k, v in headers.items()}, raw)


def adapter(*responses: Any) -> tuple[GitHubApiAdapter, Recorder]:
    recorder = Recorder(*responses)
    return GitHubApiAdapter(
        lambda: TOKEN, transport=recorder, base_url="https://api.github.com"
    ), recorder


def test_a07_r05_every_request_carries_the_documented_headers_and_no_other_host() -> None:
    api, rec = adapter(ok({"login": "tester"}))
    assert api.viewer() == "tester"
    (req,) = rec.requests
    assert req["method"] == "GET" and req["url"] == "https://api.github.com/user"
    assert req["headers"] == {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ai-blog-workspace",
        "Authorization": f"Bearer {TOKEN}",
    }
    assert req["timeout"] == 35  # 5 s connect + 30 s read


def test_a07_r05_base_url_comes_from_the_setting(settings: Any) -> None:
    settings.AIBW_GITHUB_API_BASE = "https://ghe.example.com/api/v3/"
    rec = Recorder(ok({"login": "x"}))
    GitHubApiAdapter(lambda: TOKEN, transport=rec).viewer()
    assert rec.requests[0]["url"] == "https://ghe.example.com/api/v3/user"


def test_a07_r05_repository_endpoints() -> None:
    api, rec = adapter(
        ok([REPO, {**REPO, "name": "b", "permissions": {"push": False}}], link='<x>; rel="next"'),
        ok(REPO),
        ok(
            {
                "name": "main",
                "protected": True,
                "commit": {"sha": "c" * 40, "commit": {"tree": {"sha": "t" * 40}}},
            }
        ),
    )
    items, more = api.list_repositories(page=2, per_page=2)
    assert more is True and [(r.owner, r.name, r.private, r.can_push) for r in items] == [
        ("tester", "blog", True, True),
        ("tester", "b", True, False),
    ]
    info = api.get_repository("tester", "blog")
    assert (info.default_branch, info.html_url) == ("main", "https://github.com/tester/blog")
    head = api.get_branch("tester", "blog", "feature/x y")
    assert (head.commit_sha, head.tree_sha, head.protected) == ("c" * 40, "t" * 40, True)
    list_url = urllib.parse.urlsplit(rec.requests[0]["url"])
    assert list_url.path == "/user/repos"
    assert dict(urllib.parse.parse_qsl(list_url.query)) == {
        "affiliation": "owner,collaborator,organization_member",
        "sort": "full_name",
        "per_page": "2",
        "page": "2",
    }
    assert rec.requests[1]["url"] == "https://api.github.com/repos/tester/blog"
    assert (
        rec.requests[2]["url"] == "https://api.github.com/repos/tester/blog/branches/feature/x%20y"
    )


def test_a07_r05_a_short_page_without_link_header_is_the_last() -> None:
    api, _ = adapter(ok([REPO]))
    _, more = api.list_repositories(page=1, per_page=50)
    assert more is False


def test_a07_r05_file_lookup_uses_the_contents_api_and_maps_404_to_none() -> None:
    api, rec = adapter(ok({"type": "file", "sha": "a" * 40}), ok({"message": "Not Found"}, 404))
    assert api.get_blob_sha("tester", "blog", "main", "posts/한글 글.md") == "a" * 40
    assert api.get_blob_sha("tester", "blog", "main", "posts/none.md") is None
    first = urllib.parse.urlsplit(rec.requests[0]["url"])
    assert first.path == "/repos/tester/blog/contents/posts/%ED%95%9C%EA%B8%80%20%EA%B8%80.md"
    assert dict(urllib.parse.parse_qsl(first.query)) == {"ref": "main"}


def test_a07_r05_a_directory_is_not_a_file() -> None:
    api, _ = adapter(ok([{"type": "file", "sha": "a" * 40}]))
    with pytest.raises(GitHubInvalid):
        api.get_blob_sha("tester", "blog", "main", "posts")


def test_a07_r05_blob_download_decodes_base64_and_refuses_large_blobs() -> None:
    content = "안녕".encode()
    api, rec = adapter(
        ok(
            {
                "encoding": "base64",
                "size": len(content),
                "content": base64.encodebytes(content).decode(),
            }
        ),
        ok({"encoding": "base64", "size": 5000, "content": ""}),
        ok({"encoding": "utf-8", "size": 1, "content": "x"}),
    )
    assert api.get_blob("tester", "blog", "b" * 40) == content
    with pytest.raises(GitHubTooLarge):
        api.get_blob("tester", "blog", "b" * 40, max_bytes=1000)
    with pytest.raises(GitHubInvalid):
        api.get_blob("tester", "blog", "b" * 40)
    assert rec.requests[0]["url"].endswith(f"/git/blobs/{'b' * 40}")


def test_a07_r05_the_git_data_write_sequence_never_forces() -> None:
    api, rec = adapter(
        ok({"sha": "1" * 40}, 201),
        ok({"sha": "2" * 40}, 201),
        ok({"sha": "3" * 40}, 201),
        ok({"object": {"sha": "3" * 40}}),
        ok({"ref": "refs/heads/main"}, 201),
    )
    assert api.create_blob("tester", "blog", b"hello") == "1" * 40
    tree = api.create_tree(
        "tester",
        "blog",
        base_tree_sha="t" * 40,
        changes=[TreeChange("posts/a.md", "1" * 40), TreeChange("old.md", None)],
    )
    commit = api.create_commit("tester", "blog", message="m", tree_sha=tree, parent_sha="p" * 40)
    api.update_branch("tester", "blog", "main", commit)
    api.create_branch("tester", "blog", "aibw/publish/x", commit)
    blob, tree_req, commit_req, update, create = rec.requests
    assert blob["method"] == "POST" and blob["url"].endswith("/git/blobs")
    assert blob["json"] == {"content": base64.b64encode(b"hello").decode(), "encoding": "base64"}
    assert tree_req["json"] == {
        "base_tree": "t" * 40,
        "tree": [
            {"path": "posts/a.md", "mode": "100644", "type": "blob", "sha": "1" * 40},
            {"path": "old.md", "mode": "100644", "type": "blob", "sha": None},
        ],
    }
    assert commit_req["json"] == {"message": "m", "tree": "2" * 40, "parents": ["p" * 40]}
    assert update["method"] == "PATCH" and update["url"].endswith("/git/refs/heads/main")
    assert update["json"] == {"sha": "3" * 40, "force": False}
    assert create["method"] == "POST" and create["url"].endswith("/git/refs")
    assert create["json"] == {"ref": "refs/heads/aibw/publish/x", "sha": "3" * 40}
    assert all(
        "force" not in (r["json"] or {}) or r["json"]["force"] is False for r in rec.requests
    )


def test_a07_r05_branch_ref_lookup() -> None:
    api, rec = adapter(
        ok({"ref": "refs/heads/x", "object": {"sha": "9" * 40}}),
        ok({"message": "Not Found"}, 404),
        ok([{"ref": "refs/heads/x1"}, {"ref": "refs/heads/x2"}]),
    )
    assert api.get_branch_sha("tester", "blog", "x") == "9" * 40
    assert api.get_branch_sha("tester", "blog", "y") is None
    assert api.get_branch_sha("tester", "blog", "x") is None  # a prefix match is not the branch
    assert rec.requests[0]["url"].endswith("/git/ref/heads/x")


def test_a07_r05_pull_request_calls() -> None:
    pr = {
        "number": 7,
        "state": "closed",
        "merged_at": "2026-12-12T00:00:00Z",
        "merge_commit_sha": "m" * 40,
        "head": {"ref": "aibw/publish/x"},
        "base": {"ref": "main"},
        "html_url": "https://github.com/tester/blog/pull/7",
    }
    api, rec = adapter(
        ok([pr]),
        ok([]),
        ok({**pr, "state": "open", "merged_at": None, "merged": False}, 201),
        ok({**pr, "merged": True}),
    )
    found = api.find_pull_request(
        "tester", "blog", head_branch="aibw/publish/x", base_branch="main"
    )
    assert found is not None and found.merged and found.state == "CLOSED"
    assert found.merge_commit_sha == "m" * 40 and found.number == 7
    assert api.find_pull_request("tester", "blog", head_branch="n", base_branch="main") is None
    created = api.create_pull_request(
        "tester", "blog", title="t", body="b", head_branch="aibw/publish/x", base_branch="main"
    )
    assert created.state == "OPEN" and created.merged is False and created.merge_commit_sha is None
    assert api.get_pull_request("tester", "blog", 7).merged is True
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(rec.requests[0]["url"]).query))
    assert query == {"head": "tester:aibw/publish/x", "base": "main", "state": "all"}
    assert rec.requests[2]["json"] == {
        "title": "t",
        "body": "b",
        "head": "aibw/publish/x",
        "base": "main",
    }


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (ok({"message": "Bad credentials"}, 401), GitHubAuthError),
        (ok({"message": "limit"}, 429), GitHubRateLimited),
        (ok({"message": "limit"}, 403, x_ratelimit_remaining="0"), GitHubRateLimited),
        (ok({"message": "abuse"}, 403, retry_after="30"), GitHubRateLimited),
        (
            ok({"message": "Resource not accessible"}, 403, x_ratelimit_remaining="12"),
            GitHubForbidden,
        ),
        (ok({"message": "Not Found"}, 404), GitHubNotFound),
        (ok({"message": "Git Repository is empty."}, 409), GitHubConflict),
        (ok({"message": "Update is not a fast forward"}, 422), GitHubConflict),
        (ok({"message": "Reference already exists"}, 422), GitHubConflict),
        (ok({"message": "Validation Failed"}, 422), GitHubInvalid),
        (ok({"message": "Protected branch update failed"}, 422), GitHubProtected),
        (ok({"message": "At least 1 approving review is required"}, 403), GitHubForbidden),
        (ok({"message": "Required status check is expected"}, 403), GitHubProtected),
        (ok({"message": "Changes must be made through a pull request."}, 403), GitHubProtected),
        (ok(b"<html>bad gateway</html>", 502), GitHubUnavailable),
        (ok({"message": "x"}, 500), GitHubUnavailable),
        (ok({"message": "x"}, 418), GitHubInvalid),
    ],
)
def test_a07_r05_http_errors_map_to_adapter_exceptions(response: HttpResponse, error: type) -> None:
    api, _ = adapter(response)
    with pytest.raises(error) as caught:
        api.get_repository("tester", "blog")
    assert TOKEN not in str(caught.value) and "Bad credentials" not in str(caught.value)


def test_a07_r05_rate_limit_waits_follow_the_headers_with_a_cap(monkeypatch: Any) -> None:
    monkeypatch.setattr("apps.publish.adapters.github_api.time.time", lambda: 1_000)
    cases = [
        (ok({}, 429, retry_after="45"), 45),
        (ok({}, 403, x_ratelimit_remaining="0", x_ratelimit_reset="1090"), 90),
        (ok({}, 403, x_ratelimit_remaining="0", x_ratelimit_reset="999999"), 3600),
        (ok({}, 403, retry_after="99999"), 3600),
        (ok({}, 429), 60),
        (ok({}, 429, retry_after="soon"), 60),
        (ok({}, 403, x_ratelimit_remaining="0", x_ratelimit_reset="900"), 1),
    ]
    for response, wait in cases:
        api, _ = adapter(response)
        with pytest.raises(GitHubRateLimited) as caught:
            api.viewer()
        assert caught.value.retry_after_seconds == wait, response.headers


def test_a07_r05_transport_failures_map_to_timeout_and_unavailable() -> None:
    api, _ = adapter(TransportTimeout("t"), TransportError("refused"), ok(b"not json"))
    with pytest.raises(GitHubTimeout):
        api.viewer()
    with pytest.raises(GitHubUnavailable):
        api.viewer()
    with pytest.raises(GitHubUnavailable):
        api.viewer()


def test_a07_r05_the_token_is_read_from_a10_on_every_call() -> None:
    tokens = iter(["one", "two"])
    rec = Recorder(ok({"login": "a"}), ok({"login": "a"}))
    api = GitHubApiAdapter(lambda: next(tokens), transport=rec, base_url="https://api.github.com")
    api.viewer()
    api.viewer()
    assert [r["headers"]["Authorization"] for r in rec.requests] == ["Bearer one", "Bearer two"]


# --- the urllib layer against a loopback server -------------------------------------------


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/same":
            self.send_response(302)
            self.send_header("Location", "/target")
            self.end_headers()
        elif self.path == "/other":
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{self.server.server_port}/target")  # type: ignore[attr-defined]
            self.end_headers()
        elif self.path == "/limited":
            body = b'{"message":"rate"}'
            self.send_response(403)
            self.send_header("x-ratelimit-remaining", "0")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            body = json.dumps(
                {"auth": self.headers.get("Authorization"), "path": self.path}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def log_message(self, *args: Any) -> None:
        pass


@pytest.fixture
def loopback() -> Any:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()


def test_a07_r05_urllib_transport_follows_only_same_host_redirects(loopback: str) -> None:
    transport = UrllibTransport()
    headers = {"Authorization": "Bearer t"}
    same = transport.request(
        "GET", f"{loopback}/same", headers=headers, body=None, timeout=5, max_bytes=1000
    )
    assert same.status == 200 and json.loads(same.body)["path"] == "/target"
    other = transport.request(
        "GET", f"{loopback}/other", headers=headers, body=None, timeout=5, max_bytes=1000
    )
    assert other.status == 302  # not followed to another host (127.0.0.1 -> localhost)
    limited = transport.request(
        "GET", f"{loopback}/limited", headers=headers, body=None, timeout=5, max_bytes=1000
    )
    assert limited.status == 403 and limited.headers["x-ratelimit-remaining"] == "0"


def test_a07_r05_urllib_transport_refuses_plain_http_to_other_hosts() -> None:
    transport = UrllibTransport()
    for url in ("http://example.com/x", "ftp://example.com/x", "file:///etc/passwd"):
        with pytest.raises(TransportError):
            transport.request("GET", url, headers={}, body=None, timeout=1, max_bytes=10)


def test_a07_r05_the_full_adapter_works_over_a_real_socket(loopback: str) -> None:
    api = GitHubApiAdapter(lambda: TOKEN, base_url=loopback)
    with pytest.raises(GitHubRateLimited):
        api._get("/limited")


# --- adapter selection --------------------------------------------------------------------


def test_a07_r05_get_adapter_picks_fake_only_in_test(settings: Any, user: Any) -> None:
    import uuid

    assert isinstance(get_adapter(uuid.uuid4()), FakeGitHubAdapter)
    settings.APP_ENV = "STAGING"
    with pytest.raises(ImproperlyConfigured):
        get_adapter(uuid.uuid4())
    settings.AIBW_EXTERNAL_MODE = "real"
    assert isinstance(get_adapter(user.pk), GitHubApiAdapter)


def test_a07_r05_git_blob_sha_matches_git() -> None:
    assert git_blob_sha(b"") == "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
    assert git_blob_sha(b"hello\n") == "ce013625030ba8dba906f756967f9e9ca394464a"

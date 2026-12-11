"""A03 test helpers: a CSRF-enforcing JSON client and document builders."""

from __future__ import annotations

import json
import uuid
from typing import Any

from django.test import Client

from apps.accounts.models import User

PASSWORD = "correct-horse-battery-9"
HOST = "127.0.0.1:18580"


class Api:
    """Django test Client with CSRF enforcement on, like a real browser session."""

    def __init__(self) -> None:
        self.client = Client(enforce_csrf_checks=True, HTTP_HOST=HOST)

    def csrf(self) -> str:
        resp = self.client.get("/api/v1/auth/csrf")
        assert resp.status_code == 200, resp.content
        return str(json.loads(resp.content)["csrf_token"])

    def login(self, email: str) -> None:
        resp = self.send("post", "/api/v1/auth/login", {"email": email, "password": PASSWORD})
        assert resp.status_code == 200, resp.content

    def send(self, method: str, path: str, data: Any = None, *, csrf: str | bool = True) -> Any:
        headers: dict[str, Any] = {}
        if csrf is not False:
            headers["HTTP_X_CSRFTOKEN"] = self.csrf() if csrf is True else csrf
        body = "" if data is None else json.dumps(data)
        return getattr(self.client, method)(
            path, data=body, content_type="application/json", **headers
        )

    def get(self, path: str, **params: Any) -> Any:
        return self.client.get(path, params)

    def post(self, path: str, data: Any = None, **kw: Any) -> Any:
        return self.send("post", path, data if data is not None else {}, **kw)

    def put(self, path: str, data: Any = None, **kw: Any) -> Any:
        return self.send("put", path, data, **kw)

    def patch(self, path: str, data: Any = None, **kw: Any) -> Any:
        return self.send("patch", path, data, **kw)

    def delete(self, path: str, **kw: Any) -> Any:
        return self.send("delete", path, None, **kw)


def make_user(email: str) -> User:
    return User.objects.create_user(email=email, password=PASSWORD)


def key() -> str:
    return str(uuid.uuid4())


def text_node(text: str, *marks: str) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": text}
    if marks:
        node["marks"] = [{"type": m} for m in marks]
    return node


def paragraph(text: str) -> dict[str, Any]:
    return {"type": "paragraph", "content": [text_node(text)]}


def document(*blocks: dict[str, Any], asset_ids: tuple[str, ...] = ()) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "doc": {"type": "doc", "content": list(blocks) or [{"type": "paragraph"}]},
        "asset_ids": sorted(asset_ids),
    }


def doc_of(*texts: str) -> dict[str, Any]:
    return document(*[paragraph(t) for t in texts])


def create_post(api: Api, title: str = "", **extra: Any) -> dict[str, Any]:
    resp = api.post("/api/v1/posts", {"idempotency_key": key(), "title": title, **extra})
    assert resp.status_code == 201, resp.content
    body: dict[str, Any] = json.loads(resp.content)
    return body


def save(api: Api, post: dict[str, Any], doc: dict[str, Any]) -> dict[str, Any]:
    """PUT the draft at the post's current revision; returns the DraftAck."""
    resp = api.put(
        f"/api/v1/posts/{post['id']}/draft",
        {"base_revision": post["revision"], "document": doc, "idempotency_key": key()},
    )
    assert resp.status_code == 200, resp.content
    ack: dict[str, Any] = json.loads(resp.content)
    post["revision"] = ack["revision"]
    return ack


def fetch(api: Api, post_id: str) -> dict[str, Any]:
    resp = api.get(f"/api/v1/posts/{post_id}")
    assert resp.status_code == 200, resp.content
    body: dict[str, Any] = json.loads(resp.content)
    return body


def body_of(resp: Any) -> Any:
    return json.loads(resp.content)


def connect_drive(api: Api) -> None:
    """Connect Google Drive through the real (fake-provider) OAuth flow of A10."""
    import urllib.parse

    started = api.post("/api/v1/auth/connections/google_drive/start")
    assert started.status_code == 200, started.content
    parsed = urllib.parse.urlsplit(json.loads(started.content)["authorization_url"])
    landing = api.client.get(f"{parsed.path}?{parsed.query}")
    assert landing.status_code == 302 and "connected=google_drive" in landing["Location"]

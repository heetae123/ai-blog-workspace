"""Shared helpers for the A10 tests: a CSRF-enforcing client and fake-OAuth plumbing."""

from __future__ import annotations

import json
import urllib.parse
from typing import Any

from django.conf import settings
from django.test import Client

from apps.accounts.models import User

PUBLIC_HOST = "127.0.0.1:18580"
PASSWORD = "correct-horse-battery-9"
BASE = "/api/v1/auth"


class Api:
    """Django test Client with CSRF enforcement on, like a real browser session."""

    def __init__(self, host: str = PUBLIC_HOST) -> None:
        self.client = Client(enforce_csrf_checks=True, HTTP_HOST=host)

    # --- plumbing -----------------------------------------------------------------------
    def csrf(self) -> str:
        resp = self.client.get(f"{BASE}/csrf")
        assert resp.status_code == 200, resp.content
        return str(json.loads(resp.content)["csrf_token"])

    def post(self, path: str, data: Any = None, *, csrf: str | bool = True, **extra: Any) -> Any:
        token = self.csrf() if csrf is True else csrf
        headers: dict[str, Any] = {"HTTP_X_CSRFTOKEN": token} if token else {}
        body = "" if data is None else json.dumps(data)
        return self.client.post(
            path, data=body, content_type="application/json", **headers, **extra
        )

    def patch(self, path: str, data: Any, *, csrf: str | bool = True) -> Any:
        token = self.csrf() if csrf is True else csrf
        headers: dict[str, Any] = {"HTTP_X_CSRFTOKEN": token} if token else {}
        return self.client.patch(
            path, data=json.dumps(data), content_type="application/json", **headers
        )

    def delete(self, path: str, *, csrf: str | bool = True) -> Any:
        token = self.csrf() if csrf is True else csrf
        headers: dict[str, Any] = {"HTTP_X_CSRFTOKEN": token} if token else {}
        return self.client.delete(path, **headers)

    def get(self, path: str, **extra: Any) -> Any:
        return self.client.get(path, **extra)

    # --- auth ---------------------------------------------------------------------------
    def login(self, email: str, password: str = PASSWORD) -> Any:
        return self.post(f"{BASE}/login", {"email": email, "password": password})

    def session_key(self) -> str | None:
        morsel = self.client.cookies.get(settings.SESSION_COOKIE_NAME)
        return morsel.value if morsel else None

    # --- OAuth --------------------------------------------------------------------------
    def start(self, provider: str, data: dict[str, Any] | None = None) -> Any:
        return self.post(f"{BASE}/connections/{provider}/start", data)

    def follow(self, authorization_url: str, *, code: str | None = None, **replace: str) -> Any:
        """Open the (fake) authorization URL: we land on our own callback with its query."""
        parsed = urllib.parse.urlsplit(authorization_url)
        assert f"{parsed.scheme}://{parsed.netloc}" == settings.AIBW_PUBLIC_ORIGIN
        query = dict(urllib.parse.parse_qsl(parsed.query))
        if code is not None:
            query["code"] = code
        query.update(replace)
        query = {k: v for k, v in query.items() if v != ""}
        return self.client.get(f"{parsed.path}?{urllib.parse.urlencode(query)}")


def make_user(
    email: str = "owner@example.com", *, admin: bool = True, password: str = PASSWORD
) -> User:
    if admin:
        return User.objects.create_superuser(email=email, password=password)
    return User.objects.create_user(email=email, password=password)


def logged_in(user: User | None = None, host: str = PUBLIC_HOST) -> tuple[Api, User]:
    user = user or make_user()
    api = Api(host)
    resp = api.login(user.email)
    assert resp.status_code == 200, resp.content
    return api, user


def connect(api: Api, provider: str, code: str | None = None, **start_data: Any) -> Any:
    """Run the whole CONNECT flow through HTTP: start, follow, callback. Returns the callback."""
    started = api.start(provider, start_data or None)
    assert started.status_code == 200, started.content
    return api.follow(json.loads(started.content)["authorization_url"], code=code)

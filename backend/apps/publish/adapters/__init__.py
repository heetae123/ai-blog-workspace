"""GitHub adapters. ``get_adapter`` picks the fake (TEST only) or the real REST adapter."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from apps.publish.adapters.base import GitHubAdapter


def get_adapter(owner_id: uuid.UUID) -> GitHubAdapter:
    """Adapter for one owner according to ``AIBW_EXTERNAL_MODE`` (fake is TEST-only, 7)."""
    if settings.AIBW_EXTERNAL_MODE == "fake":
        if settings.APP_ENV != "TEST":
            raise ImproperlyConfigured("The fake GitHub adapter is only allowed when APP_ENV=TEST.")
        from apps.publish.adapters.fake_github import FakeGitHubAdapter

        return FakeGitHubAdapter(owner_id)
    from apps.accounts.interfaces import get_access_token
    from apps.publish.adapters.github_api import GitHubApiAdapter

    return GitHubApiAdapter(token_provider=lambda: get_access_token(owner_id, "GITHUB"))


__all__ = ["get_adapter"]

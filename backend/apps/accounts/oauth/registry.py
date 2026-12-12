"""Adapter selection: fake adapters in TEST (AIBW_EXTERNAL_MODE=fake), real ones otherwise."""

from __future__ import annotations

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from apps.accounts.oauth.base import OAuthAdapter
from apps.accounts.oauth.fake_provider import FakeAdapter
from apps.accounts.oauth.github import GitHubAdapter
from apps.accounts.oauth.google_drive import GoogleDriveAdapter
from apps.accounts.oauth.google_login import GoogleLoginAdapter
from shared.errors import AppError

_real_cache: dict[tuple[str, str, str], OAuthAdapter] = {}


def not_configured(provider: str) -> AppError:
    return AppError(
        "A10_OAUTH_NOT_CONFIGURED",
        503,
        "이 로그인·연결 방식이 아직 설정되지 않았습니다. 관리자에게 문의해 주세요.",
        False,
        {"provider": provider},
    )


def get_adapter(provider: str) -> OAuthAdapter:
    if settings.AIBW_EXTERNAL_MODE == "fake":
        if settings.APP_ENV != "TEST":
            raise ImproperlyConfigured("The fake OAuth provider is only allowed when APP_ENV=TEST.")
        return FakeAdapter(provider)
    if provider == "GITHUB":
        client_id, secret = settings.AIBW_GITHUB_CLIENT_ID, settings.AIBW_GITHUB_CLIENT_SECRET
    else:
        client_id, secret = settings.AIBW_GOOGLE_CLIENT_ID, settings.AIBW_GOOGLE_CLIENT_SECRET
    if not client_id or not secret:
        raise not_configured(provider)
    cache_key = (provider, client_id, secret)
    adapter = _real_cache.get(cache_key)
    if adapter is None:
        if provider == "GITHUB":
            adapter = GitHubAdapter(client_id, secret)
        elif provider == "GOOGLE_DRIVE":
            adapter = GoogleDriveAdapter(client_id, secret)
        else:
            adapter = GoogleLoginAdapter(client_id, secret)
        _real_cache[cache_key] = adapter
    return adapter

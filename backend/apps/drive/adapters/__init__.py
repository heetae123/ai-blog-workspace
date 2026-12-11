"""Drive adapters. ``get_adapter`` picks the fake (TEST only) or the real REST adapter."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from apps.drive.adapters.base import DriveAdapter


def get_adapter(owner_id: uuid.UUID) -> DriveAdapter:
    """Adapter for one owner according to ``AIBW_EXTERNAL_MODE`` (fake is TEST-only, 7)."""
    if settings.AIBW_EXTERNAL_MODE == "fake":
        if settings.APP_ENV != "TEST":
            raise ImproperlyConfigured("The fake Drive adapter is only allowed when APP_ENV=TEST.")
        from apps.drive.adapters.fake_drive import FakeDriveAdapter

        return FakeDriveAdapter(owner_id)
    from apps.accounts.interfaces import get_access_token
    from apps.drive.adapters.google_drive import GoogleDriveAdapter

    return GoogleDriveAdapter(token_provider=lambda: get_access_token(owner_id, "GOOGLE_DRIVE"))


__all__ = ["get_adapter"]

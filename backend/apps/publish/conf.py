"""Limits (MODULE_CONTRACTS 17.4): ``settings.<NAME>`` wins, else the contract default."""

from __future__ import annotations

from django.conf import settings

MIB = 1024 * 1024
MAX_ASSETS = 40


def setting(name: str, default: int) -> int:
    return int(getattr(settings, name, default))


def preview_ttl_seconds() -> int:
    return setting("AIBW_PUBLISH_PREVIEW_TTL_SECONDS", 24 * 3600)


def asset_max_bytes() -> int:
    return setting("AIBW_PUBLISH_ASSET_MAX_BYTES", 25 * MIB)


def total_max_bytes() -> int:
    return setting("AIBW_PUBLISH_TOTAL_MAX_BYTES", 50 * MIB)

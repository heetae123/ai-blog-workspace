"""Limits (MODULE_CONTRACTS 15): ``settings.<NAME>`` wins, else the contract default."""

from __future__ import annotations

from django.conf import settings

MIB = 1024 * 1024


def setting(name: str, default: int) -> int:
    return int(getattr(settings, name, default))


def max_bytes() -> int:
    return setting("AIBW_ASSET_MAX_BYTES", 50 * MIB)


def image_max_bytes() -> int:
    return setting("AIBW_ASSET_IMAGE_MAX_BYTES", 20 * MIB)


def image_max_side() -> int:
    return setting("AIBW_ASSET_IMAGE_MAX_SIDE", 10_000)


def image_max_pixels() -> int:
    return setting("AIBW_ASSET_IMAGE_MAX_PIXELS", 40_000_000)


def max_count() -> int:
    return setting("AIBW_ASSET_MAX_COUNT", 10_000)


def quota_bytes() -> int:
    return setting("AIBW_ASSET_QUOTA_BYTES", 5 * 1024 * MIB)


def publish_max_bytes() -> int:
    return setting("AIBW_PUBLISH_ASSET_MAX_BYTES", 25 * MIB)


def reference_max_count() -> int:
    return setting("AIBW_REFERENCE_MAX_COUNT", 10_000)


def post_reference_max() -> int:
    return setting("AIBW_POST_REFERENCE_MAX", 200)


def retry_after_seconds() -> int:
    return setting("AIBW_ASSET_UPLOAD_RETRY_SECONDS", 600)


def auto_attempts() -> int:
    return setting("AIBW_ASSET_UPLOAD_AUTO_ATTEMPTS", 3)


def tick_seconds() -> int:
    return setting("AIBW_ASSET_TICK_SECONDS", 30)

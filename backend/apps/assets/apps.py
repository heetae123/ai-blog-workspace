"""A06: Assets, attachments and references."""

from django.apps import AppConfig


class AssetsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.assets"
    verbose_name = "A06 Assets, attachments and references"

    def ready(self) -> None:
        """Register the ASSET_UPLOAD executor with A09 and the usage sink with A03 (15.3, 15.5)."""
        from apps.assets.handlers import register_handlers
        from apps.assets.usage import SINK
        from apps.posts.interfaces import register_asset_usage_sink

        register_handlers()
        register_asset_usage_sink(SINK)

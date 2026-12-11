"""A05: Google Drive original storage and versions."""

from django.apps import AppConfig


class DriveConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.drive"
    verbose_name = "A05 Google Drive original storage and versions"

    def ready(self) -> None:
        """Register the executors with A09 and the original store with A03 (14.5, 13.10)."""
        from apps.drive.handlers import register_handlers
        from apps.drive.store import STORE
        from apps.posts.interfaces import register_original_store

        register_handlers()
        register_original_store(STORE)

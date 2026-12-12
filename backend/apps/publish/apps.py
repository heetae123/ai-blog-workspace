"""A07: GitHub publishing."""

from django.apps import AppConfig


class PublishConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.publish"
    verbose_name = "A07 GitHub publishing"

    def ready(self) -> None:
        """Register the executors and the job listener with A09 (17.6)."""
        from apps.jobs.interfaces import register_job_listener
        from apps.publish.handlers import register_handlers
        from apps.publish.listener import on_job_event

        register_handlers()
        register_job_listener(on_job_event)

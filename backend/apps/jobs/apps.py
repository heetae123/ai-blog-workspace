from django.apps import AppConfig


class JobsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.jobs"
    verbose_name = "A09 Durable jobs, state transitions, retry and recovery"

    def ready(self) -> None:
        """Wire A09-Orchestration (MODULE_CONTRACTS 19.1): the only import of the package."""
        from apps.jobs.orchestration.registration import register

        register()

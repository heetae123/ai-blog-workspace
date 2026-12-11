from django.apps import AppConfig


class AdminopsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.adminops"
    verbose_name = "A11 Admin, monitoring and notifications"

    def ready(self) -> None:
        # A11 depends on A09-Core only through its public port (MODULE_CONTRACTS 20.1).
        from apps.adminops import listener, maintenance
        from apps.jobs.interfaces import register_job_listener, register_periodic

        register_job_listener(listener.on_job_event)
        register_periodic("a11.prune", maintenance.prune, every_seconds=86400)
        register_periodic("a11.backup_stale", maintenance.backup_stale_task, every_seconds=3600)

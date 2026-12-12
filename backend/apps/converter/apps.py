import shutil
from pathlib import Path
from typing import Any

from django.apps import AppConfig
from django.conf import settings
from django.core import checks


def check_converter_files(app_configs: Any, **kwargs: Any) -> list[checks.CheckMessage]:
    """Warn (never fail) when Node or the built CLI is missing (`npm run build` in the package)."""
    problems: list[checks.CheckMessage] = []
    node = str(getattr(settings, "AIBW_NODE_BIN", "node"))
    if shutil.which(node) is None:
        problems.append(checks.Warning(f"Node binary not found: {node!r}", id="converter.W001"))
    cli = str(getattr(settings, "AIBW_CONVERTER_CLI", ""))
    if not cli or not Path(cli).is_file():
        problems.append(
            checks.Warning(
                f"Converter CLI not built: {cli!r} (run `npm run build` in packages/converter)",
                id="converter.W002",
            )
        )
    return problems


class ConverterConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.converter"
    verbose_name = "A04 Server-side bridge to the shared TypeScript converter"

    def ready(self) -> None:
        checks.register(check_converter_files)

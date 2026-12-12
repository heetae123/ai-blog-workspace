"""Delete every stored external credential without calling a provider (MODULE_CONTRACTS 21.6).

Run after restoring a backup into another environment so that it cannot write to the
production Drive folder or repository. Users reconnect afterwards.
"""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.accounts.models import ExternalConnection, OAuthState


class Command(BaseCommand):
    help = "Delete all stored external credentials (Drive, GitHub tokens) and pending OAuth states."

    def handle(self, *args: Any, **options: Any) -> None:
        with transaction.atomic():
            # GOOGLE_LOGIN rows hold no tokens (sign-in only); the login link is not a credential.
            connections, _ = ExternalConnection.objects.exclude(provider="GOOGLE_LOGIN").delete()
            ExternalConnection.objects.filter(provider="GOOGLE_LOGIN").update(
                access_token_enc="", refresh_token_enc=""
            )
            states, _ = OAuthState.objects.all().delete()
        self.stdout.write(f"quarantined connections={connections} oauth_states={states}")

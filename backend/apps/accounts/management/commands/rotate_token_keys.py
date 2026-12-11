"""Re-encrypt stored tokens with the current (first) key of AIBW_TOKEN_ENC_KEYS."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.models import ExternalConnection, OAuthState


class Command(BaseCommand):
    help = "Re-encrypt access/refresh tokens and PKCE verifiers with the first configured key."

    def handle(self, *args: Any, **options: Any) -> None:
        rotated = failed = 0
        for pk in ExternalConnection.objects.values_list("pk", flat=True):
            with transaction.atomic():
                row = ExternalConnection.objects.select_for_update().get(pk=pk)
                try:
                    if row.access_token_enc:
                        row.access_token_enc = crypto.rotate(row.access_token_enc)
                    if row.refresh_token_enc:
                        row.refresh_token_enc = crypto.rotate(row.refresh_token_enc)
                except crypto.TokenDecryptError:
                    # The old key is gone: the user must reconnect (12.4).
                    row.status = ExternalConnection.Status.REAUTH_REQUIRED
                    row.error_code = "A10_CONNECTION_REAUTH_REQUIRED"
                    row.last_checked_at = timezone.now()
                    row.save(update_fields=["status", "error_code", "last_checked_at"])
                    failed += 1
                    continue
                row.save(update_fields=["access_token_enc", "refresh_token_enc"])
                rotated += 1
        pending = 0
        for state in OAuthState.objects.filter(used_at__isnull=True, expires_at__gt=timezone.now()):
            try:
                state.code_verifier_enc = crypto.rotate(state.code_verifier_enc)
                state.save(update_fields=["code_verifier_enc"])
                pending += 1
            except crypto.TokenDecryptError:
                state.delete()
        OAuthState.objects.filter(expires_at__lte=timezone.now()).delete()
        self.stdout.write(f"rotated={rotated} reauth_required={failed} pending_states={pending}")

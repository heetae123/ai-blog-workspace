"""Stored external credentials: save, refresh, status reports, disconnect (12.4)."""

from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timedelta
from typing import Literal

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.dto import ConnectionSummary, ConnectionView
from apps.accounts.models import ExternalConnection, User
from apps.accounts.oauth.base import OAuthAdapterError, TokenSet
from apps.accounts.oauth.registry import get_adapter
from apps.accounts.providers import PROVIDER_ORDER, ProviderKey
from shared.errors import AppError, ErrorCode

logger = logging.getLogger("apps.accounts")

REFRESH_MARGIN = timedelta(seconds=60)
REAUTH_CODE = "A10_CONNECTION_REAUTH_REQUIRED"
_ERROR_CODE = re.compile(r"^(A\d\d_[A-Z0-9_]+|[A-Z_]+)$")

Status = ExternalConnection.Status


def not_connected() -> AppError:
    return AppError(
        "A10_CONNECTION_NOT_CONNECTED",
        409,
        "외부 서비스가 연결되어 있지 않습니다. 설정에서 먼저 연결해 주세요.",
    )


def reauth_required() -> AppError:
    return AppError(
        REAUTH_CODE,
        409,
        "외부 서비스 연결이 만료되었거나 취소되었습니다. 설정에서 다시 연결해 주세요.",
    )


def to_view(provider: str, row: ExternalConnection | None) -> ConnectionView:
    if row is None:
        return ConnectionView(provider=provider, status="NOT_CONNECTED")
    failing = row.status in (Status.REAUTH_REQUIRED, Status.ERROR)
    return ConnectionView(
        provider=provider,
        status=row.status,
        account_label=row.account_label or None,
        scopes=tuple(row.scopes),
        connected_at=row.connected_at,
        last_checked_at=row.last_checked_at,
        error_code=row.error_code if failing else None,
    )


def list_views(owner_id: uuid.UUID) -> list[ConnectionView]:
    rows = {c.provider: c for c in ExternalConnection.objects.filter(user_id=owner_id)}
    return [to_view(p, rows.get(p)) for p in PROVIDER_ORDER]


def connection_status(owner_id: uuid.UUID, provider: ProviderKey) -> ConnectionView:
    row = ExternalConnection.objects.filter(user_id=owner_id, provider=provider).first()
    return to_view(provider, row)


def _mark(row: ExternalConnection, status: str, code: str | None) -> None:
    row.status = status
    row.error_code = code
    row.last_checked_at = timezone.now()
    row.save(update_fields=["status", "error_code", "last_checked_at", "updated_at"])


def get_access_token(owner_id: uuid.UUID, provider: ProviderKey) -> str:
    """Decrypted access token; refreshed once when it expires within 60 seconds."""
    if provider == "GOOGLE_LOGIN":
        raise not_connected()  # sign-in keeps no tokens
    if not User.objects.filter(pk=owner_id, is_active=True).exists():
        raise AppError.from_code(ErrorCode.PERMISSION_DENIED)  # disabled users get no tokens
    failure: AppError | None = None
    token = ""
    with transaction.atomic():
        row = (
            ExternalConnection.objects.select_for_update()
            .filter(user_id=owner_id, provider=provider)
            .first()
        )
        if row is None:
            raise not_connected()
        if row.status == Status.REAUTH_REQUIRED:
            raise reauth_required()
        try:
            token = crypto.decrypt(row.access_token_enc)
            if row.expires_at is not None and row.expires_at - timezone.now() <= REFRESH_MARGIN:
                token, failure = _refresh_locked(row)
        except crypto.TokenDecryptError:
            _mark(row, Status.REAUTH_REQUIRED, REAUTH_CODE)
            failure = reauth_required()
    if failure is not None:
        raise failure  # raised after the commit so the status change is kept
    return token


def _refresh_locked(row: ExternalConnection) -> tuple[str, AppError | None]:
    if not row.refresh_token_enc:
        _mark(row, Status.REAUTH_REQUIRED, REAUTH_CODE)
        return "", reauth_required()
    refresh_token = crypto.decrypt(row.refresh_token_enc)
    try:
        tokens = get_adapter(row.provider).refresh(refresh_token)
    except OAuthAdapterError as exc:
        if exc.permanent:
            _mark(row, Status.REAUTH_REQUIRED, REAUTH_CODE)
            return "", reauth_required()
        _mark(row, Status.ERROR, "A10_OAUTH_EXCHANGE_FAILED")
        return "", AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)
    except AppError as exc:  # provider no longer configured
        _mark(row, Status.ERROR, exc.code)
        return "", exc
    row.access_token_enc = crypto.encrypt(tokens.access_token)
    if tokens.refresh_token:
        row.refresh_token_enc = crypto.encrypt(tokens.refresh_token)
    row.expires_at = _expiry(tokens)
    row.status = Status.CONNECTED
    row.error_code = None
    row.last_checked_at = timezone.now()
    row.save()
    logger.info(
        "access token refreshed",
        extra={"action": "a10_token_refresh", "path": row.provider},
    )
    return tokens.access_token, None


def _expiry(tokens: TokenSet) -> datetime | None:
    if tokens.expires_in is None:
        return None
    return timezone.now() + timedelta(seconds=tokens.expires_in)


def report_connection_result(
    owner_id: uuid.UUID,
    provider: ProviderKey,
    outcome: Literal["OK", "AUTH_FAILED", "ERROR"],
    error_code: str | None = None,
) -> None:
    """Called by modules after using a credential. REAUTH_REQUIRED is only left by reconnecting."""
    safe = error_code if error_code and _ERROR_CODE.fullmatch(error_code) else None
    with transaction.atomic():
        row = (
            ExternalConnection.objects.select_for_update()
            .filter(user_id=owner_id, provider=provider)
            .first()
        )
        if row is None or row.status == Status.REAUTH_REQUIRED:
            return
        if outcome == "OK":
            _mark(row, Status.CONNECTED, None)
        elif outcome == "AUTH_FAILED":
            _mark(row, Status.REAUTH_REQUIRED, safe or "AUTH_FAILED")
        else:
            _mark(row, Status.ERROR, safe or "ERROR")


def save_credentials(
    user: User,
    provider: ProviderKey,
    tokens: TokenSet,
    *,
    label: str,
    subject: str,
    scopes: tuple[str, ...],
    status: str = Status.CONNECTED,
    error_code: str | None = None,
) -> ExternalConnection:
    """Create or replace the credential of (user, provider); tokens are stored encrypted."""
    now = timezone.now()
    row = ExternalConnection.objects.filter(user=user, provider=provider).first()
    old_refresh = row.refresh_token_enc if row else ""
    row = row or ExternalConnection(user=user, provider=provider)
    keep_tokens = status == Status.CONNECTED
    row.status = status
    row.subject = subject
    row.account_label = label
    row.scopes = list(scopes)
    has_access = keep_tokens and bool(tokens.access_token)
    row.access_token_enc = crypto.encrypt(tokens.access_token) if has_access else ""
    if keep_tokens and tokens.refresh_token:
        row.refresh_token_enc = crypto.encrypt(tokens.refresh_token)
    elif keep_tokens:
        row.refresh_token_enc = old_refresh  # provider did not rotate it
    else:
        row.refresh_token_enc = ""
    row.expires_at = _expiry(tokens) if keep_tokens else None
    row.connected_at = now
    row.last_checked_at = now
    row.error_code = error_code
    row.save()
    return row


def link_google_login(user: User, subject: str, label: str) -> None:
    """Link a Google subject to the local account (no tokens kept). Raises on a taken subject."""
    other = (
        ExternalConnection.objects.filter(provider="GOOGLE_LOGIN", subject=subject)
        .exclude(user=user)
        .exists()
    )
    if other:
        raise LinkConflictError
    try:
        with transaction.atomic():
            save_credentials(
                user,
                "GOOGLE_LOGIN",
                TokenSet(access_token=""),
                label=label,
                subject=subject,
                scopes=("openid", "email"),
            )
    except IntegrityError as exc:
        raise LinkConflictError from exc


class LinkConflictError(Exception):
    """The Google subject belongs to another local account."""


def disconnect(user: User, provider: ProviderKey) -> None:
    """Delete the credential (idempotent). Revocation at the provider is best effort."""
    if provider == "GOOGLE_LOGIN":
        row = ExternalConnection.objects.filter(user=user, provider=provider).first()
        if row is None:
            return
        if not user.has_usable_password():
            raise AppError(
                "A10_LAST_LOGIN_METHOD",
                409,
                "비밀번호가 없는 계정은 Google 로그인 연결을 해제할 수 없습니다.",
            )
        row.delete()
        return
    row = ExternalConnection.objects.filter(user=user, provider=provider).first()
    if row is None:
        return
    to_revoke = row.refresh_token_enc or row.access_token_enc
    row.delete()
    if not to_revoke:
        return
    try:
        get_adapter(provider).revoke(crypto.decrypt(to_revoke))
    except Exception:  # best effort; the credential is already gone locally
        logger.warning(
            "token revoke failed", extra={"action": "a10_revoke_failed", "path": provider}
        )


def connection_summary() -> list[ConnectionSummary]:
    """Per provider: how many active users are in each status. Database only."""
    active_users = User.objects.filter(is_active=True).count()
    rows = ExternalConnection.objects.filter(user__is_active=True).values_list("provider", "status")
    counts: dict[str, dict[str, int]] = {p: {} for p in PROVIDER_ORDER}
    for provider, status in rows:
        bucket = counts.setdefault(provider, {})
        bucket[status] = bucket.get(status, 0) + 1
    out: list[ConnectionSummary] = []
    for provider in PROVIDER_ORDER:
        by = counts[provider]
        connected = by.get(Status.CONNECTED, 0)
        reauth = by.get(Status.REAUTH_REQUIRED, 0)
        error = by.get(Status.ERROR, 0)
        out.append(
            ConnectionSummary(
                provider=provider,
                connected=connected,
                reauth_required=reauth,
                error=error,
                not_connected=max(0, active_users - connected - reauth - error),
            )
        )
    return out

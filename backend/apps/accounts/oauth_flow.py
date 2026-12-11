"""OAuth start and callback logic (MODULE_CONTRACTS 12.2). Views stay thin; errors are codes."""

from __future__ import annotations

import logging
import urllib.parse
from dataclasses import dataclass
from datetime import datetime, timedelta

from django.db import transaction
from django.http import HttpRequest
from django.utils import timezone

from apps.accounts import authn, connections, crypto
from apps.accounts.models import ExternalConnection, OAuthState, User
from apps.accounts.oauth import pkce
from apps.accounts.oauth.base import OAuthAdapter, OAuthAdapterError, TokenSet
from apps.accounts.oauth.registry import get_adapter
from apps.accounts.providers import (
    DEFAULT_CONNECTIONS_PATH,
    KEY_TO_PATH,
    PATH_TO_KEY,
    SCOPES,
    ProviderKey,
    redirect_uri,
    scopes_satisfied,
)
from shared.errors import AppError

logger = logging.getLogger("apps.accounts")

STATE_TTL = timedelta(minutes=10)
FLOW = OAuthState.Flow

STATE_INVALID = "A10_OAUTH_STATE_INVALID"
PROVIDER_DENIED = "A10_OAUTH_PROVIDER_DENIED"
EXCHANGE_FAILED = "A10_OAUTH_EXCHANGE_FAILED"
SCOPE_INSUFFICIENT = "A10_OAUTH_SCOPE_INSUFFICIENT"
NOT_LINKED = "A10_GOOGLE_ACCOUNT_NOT_LINKED"
EMAIL_UNVERIFIED = "A10_GOOGLE_EMAIL_UNVERIFIED"
ALREADY_LINKED = "A10_IDENTITY_ALREADY_LINKED"
_ADAPTER_CODES = {EXCHANGE_FAILED, SCOPE_INSUFFICIENT, EMAIL_UNVERIFIED}


class FlowError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class StartResult:
    authorization_url: str
    expires_at: datetime


def origin_mismatch(request: HttpRequest, public_origin: str) -> bool:
    """True when the request was not made on the one origin registered with the providers."""
    own = f"{request.scheme}://{request.get_host()}"
    sent = request.headers.get("Origin")
    return own != public_origin or (sent is not None and sent != public_origin)


def begin(
    *,
    provider: ProviderKey,
    flow: str,
    user: User | None,
    session_key: str,
    return_to: str,
) -> StartResult:
    """Create the single-use state and return the provider URL."""
    adapter = get_adapter(provider)
    state = pkce.new_state()
    verifier = pkce.new_code_verifier()
    nonce = pkce.new_nonce() if provider == "GOOGLE_LOGIN" else ""
    url = adapter.authorization_url(
        state,
        pkce.code_challenge(verifier),
        nonce or None,
        redirect_uri(KEY_TO_PATH[provider]),
        SCOPES[provider],
    )
    now = timezone.now()
    expires = now + STATE_TTL
    OAuthState.objects.create(
        state_hash=pkce.hash_state(state),
        provider=provider,
        flow=flow,
        user=user,
        session_key=session_key,
        code_verifier_enc=crypto.encrypt(verifier),
        nonce=nonce,
        return_to=return_to,
        expires_at=expires,
    )
    OAuthState.objects.filter(expires_at__lt=now - timedelta(days=1)).delete()
    return StartResult(url, expires)


def consume_state(raw: str, provider: ProviderKey, session_key: str | None) -> OAuthState | None:
    """Atomically use the state once (before any code exchange); None when it is not usable."""
    if not session_key or not 16 <= len(raw) <= 128:
        return None
    digest = pkce.hash_state(raw)
    now = timezone.now()
    used = OAuthState.objects.filter(
        state_hash=digest,
        provider=provider,
        session_key=session_key,
        used_at__isnull=True,
        expires_at__gt=now,
    ).update(used_at=now)
    if used != 1:
        return None
    return OAuthState.objects.select_related("user").get(state_hash=digest)


def _with_query(path: str, **params: str) -> str:
    sep = "&" if "?" in path else "?"
    return path + sep + urllib.parse.urlencode(params)


def _failure_location(row: OAuthState | None, path_provider: str, authed: bool, code: str) -> str:
    if row is not None and row.flow == FLOW.LOGIN:
        return _with_query("/login", error=code)
    if row is None and not authed:
        return _with_query("/login", error=code)
    base = row.return_to if row is not None else DEFAULT_CONNECTIONS_PATH
    return _with_query(base, error=code, provider=path_provider)


def callback_fallback(request: HttpRequest, path_provider: str, code: str) -> str:
    """Redirect target for callbacks that cannot even be matched to a state row."""
    if path_provider not in PATH_TO_KEY:  # never reflect an unknown path value
        authed = request.user.is_authenticated
        return _with_query(DEFAULT_CONNECTIONS_PATH if authed else "/login", error=code)
    return _failure_location(None, path_provider, request.user.is_authenticated, code)


def handle_callback(
    request: HttpRequest,
    path_provider: str,
    *,
    state: str,
    code: str | None,
    error: str | None,
) -> str:
    """Run the callback and return the same-origin UI path to redirect to."""
    provider = PATH_TO_KEY[path_provider]
    authed = request.user.is_authenticated
    row = consume_state(state, provider, request.session.session_key)
    if row is None:
        return _failure_location(None, path_provider, authed, STATE_INVALID)
    if row.flow != FLOW.LOGIN and (not authed or row.user_id != request.user.pk):
        return _failure_location(row, path_provider, authed, STATE_INVALID)
    try:
        if error is not None and code is None:
            raise FlowError(PROVIDER_DENIED)
        if not code or error is not None:
            raise FlowError(EXCHANGE_FAILED)
        _complete(request, row, provider, path_provider, code)
    except FlowError as exc:
        logger.info(
            "oauth callback failed",
            extra={"action": "a10_oauth_callback", "error_code": exc.code, "path": provider},
        )
        return _failure_location(row, path_provider, authed, exc.code)
    except Exception:  # e.g. IntegrityError on a concurrent callback: still a 302 (12.2)
        logger.exception(
            "oauth callback crashed", extra={"action": "a10_oauth_callback", "path": provider}
        )
        return _failure_location(row, path_provider, authed, EXCHANGE_FAILED)
    if row.flow == FLOW.LOGIN:
        return row.return_to
    return _with_query(row.return_to, connected=path_provider)


def _adapter(provider: ProviderKey) -> OAuthAdapter:
    try:
        return get_adapter(provider)
    except AppError as exc:
        raise FlowError(exc.code) from exc


def _adapter_code(exc: OAuthAdapterError) -> str:
    return exc.code if exc.code in _ADAPTER_CODES else EXCHANGE_FAILED


def _complete(
    request: HttpRequest, row: OAuthState, provider: ProviderKey, path_provider: str, code: str
) -> None:
    try:
        verifier = crypto.decrypt(row.code_verifier_enc)
    except crypto.TokenDecryptError as exc:
        raise FlowError(EXCHANGE_FAILED) from exc
    adapter = _adapter(provider)
    try:
        tokens = adapter.exchange(code, verifier, redirect_uri(path_provider))
    except OAuthAdapterError as exc:
        raise FlowError(_adapter_code(exc)) from exc
    except Exception as exc:  # provider/library surprises must not leak to the browser
        logger.warning("oauth exchange crashed", extra={"action": "a10_oauth_exchange"})
        raise FlowError(EXCHANGE_FAILED) from exc
    if row.flow == FLOW.CONNECT:
        _connect(request.user, provider, adapter, tokens)  # type: ignore[arg-type]
    else:
        _identity_flow(request, row, provider, adapter, tokens)


def _identity_flow(
    request: HttpRequest,
    row: OAuthState,
    provider: ProviderKey,
    adapter: OAuthAdapter,
    tokens: TokenSet,
) -> None:
    try:
        identity = adapter.identity(tokens, row.nonce or None)
    except OAuthAdapterError as exc:
        raise FlowError(_adapter_code(exc)) from exc
    if not identity.email_verified:
        raise FlowError(EMAIL_UNVERIFIED)
    if row.flow == FLOW.LINK:
        assert row.user is not None
        try:
            connections.link_google_login(row.user, identity.subject, identity.label)
        except connections.LinkConflictError as exc:
            raise FlowError(ALREADY_LINKED) from exc
        return
    link = (
        ExternalConnection.objects.select_related("user")
        .filter(provider="GOOGLE_LOGIN", subject=identity.subject)
        .first()
    )
    if link is None or not link.user.is_active:
        raise FlowError(NOT_LINKED)  # never create an account here (AUD-06)
    link.account_label = identity.label
    link.last_checked_at = timezone.now()
    link.save(update_fields=["account_label", "last_checked_at", "updated_at"])
    authn.start_session(request, link.user)


def _revoke_quietly(adapter: OAuthAdapter, token: str) -> None:
    try:
        adapter.revoke(token)
    except Exception:  # best effort cleanup of a token we are not going to keep
        logger.warning("token revoke failed", extra={"action": "a10_revoke_failed"})


def _connect(user: User, provider: ProviderKey, adapter: OAuthAdapter, tokens: TokenSet) -> None:
    if not scopes_satisfied(tokens.scopes, provider):
        _revoke_quietly(adapter, tokens.refresh_token or tokens.access_token)
        with transaction.atomic():
            connections.save_credentials(
                user,
                provider,
                tokens,
                label="",
                subject="",
                scopes=tokens.scopes,
                status=ExternalConnection.Status.REAUTH_REQUIRED,
                error_code=SCOPE_INSUFFICIENT,
            )
        raise FlowError(SCOPE_INSUFFICIENT)
    try:
        identity = adapter.identity(tokens, None)
    except OAuthAdapterError as exc:
        _revoke_quietly(adapter, tokens.refresh_token or tokens.access_token)
        raise FlowError(_adapter_code(exc)) from exc
    connections.save_credentials(
        user,
        provider,
        tokens,
        label=identity.label,
        subject="",
        scopes=tokens.scopes,
    )

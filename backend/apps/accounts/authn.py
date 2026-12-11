"""Password login, rate limiting, session handling (MODULE_CONTRACTS 12.1)."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from django.contrib.auth import login as django_login
from django.contrib.auth import update_session_auth_hash
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.sessions.backends.db import SessionStore
from django.contrib.sessions.models import Session
from django.db.models import Count, Max
from django.http import HttpRequest
from django.utils import timezone
from rest_framework.exceptions import Throttled

from apps.accounts.managers import normalize_email
from apps.accounts.models import LoginFailure, User
from shared.errors import AppError

logger = logging.getLogger("apps.accounts")

SESSION_LIFETIME = timedelta(days=14)
LOGIN_AT_KEY = "aibw_login_at"

EMAIL_LIMIT = 5
EMAIL_WINDOW = timedelta(minutes=15)
GLOBAL_LIMIT = 30
GLOBAL_WINDOW = timedelta(minutes=15)
GLOBAL_LOCK = timedelta(minutes=5)

_dummy_hash: str | None = None


def invalid_credentials() -> AppError:
    return AppError(
        "A10_INVALID_CREDENTIALS",
        401,
        "이메일 또는 비밀번호가 올바르지 않습니다.",
        False,
    )


def _wait_seconds(until: datetime) -> float:
    return max(1.0, (until - timezone.now()).total_seconds())


def check_login_allowed(email: str) -> None:
    """Raise Throttled (429 + Retry-After) while the email or the whole service is locked."""
    now = timezone.now()
    waits: list[float] = []
    overall = LoginFailure.objects.filter(created_at__gt=now - GLOBAL_WINDOW).aggregate(
        n=Count("id"), last=Max("created_at")
    )
    if overall["n"] >= GLOBAL_LIMIT and now < overall["last"] + GLOBAL_LOCK:
        waits.append(_wait_seconds(overall["last"] + GLOBAL_LOCK))
    mine = LoginFailure.objects.filter(email=email, created_at__gt=now - EMAIL_WINDOW).aggregate(
        n=Count("id"), last=Max("created_at")
    )
    if mine["n"] >= EMAIL_LIMIT and now < mine["last"] + EMAIL_WINDOW:
        waits.append(_wait_seconds(mine["last"] + EMAIL_WINDOW))
    if waits:
        raise Throttled(wait=max(waits))


def record_failure(email: str) -> None:
    LoginFailure.objects.create(email=email)
    LoginFailure.objects.filter(created_at__lt=timezone.now() - timedelta(days=1)).delete()


def clear_failures(email: str) -> None:
    LoginFailure.objects.filter(email=email).delete()


def _password_matches(user: User | None, raw_password: str) -> bool:
    """Always runs one hash computation so unknown emails take as long as known ones."""
    global _dummy_hash
    if user is None or not user.has_usable_password():
        if _dummy_hash is None:
            _dummy_hash = make_password("aibw-dummy-password-for-timing")
        check_password(raw_password, _dummy_hash)
        return False
    return user.check_password(raw_password)


def authenticate(email: str, raw_password: str) -> User:
    """Return the active user or raise A10_INVALID_CREDENTIALS / 429; counts failures."""
    email = normalize_email(email)
    check_login_allowed(email)
    user = User.objects.filter(email=email).first()
    ok = _password_matches(user, raw_password)
    if user is None or not ok or not user.is_active:
        record_failure(email)
        raise invalid_credentials()
    clear_failures(email)
    return user


def reauthenticate(user: User, raw_password: str) -> None:
    """Password re-check for a logged-in user (password change, google_login link)."""
    email = normalize_email(user.email)
    check_login_allowed(email)
    if not _password_matches(user, raw_password):
        record_failure(email)
        raise invalid_credentials()
    clear_failures(email)


def apply_session_expiry(request: HttpRequest) -> None:
    """Absolute 14 days from login: re-applied after every key rotation (set_expiry)."""
    now = int(timezone.now().timestamp())
    login_at = int(request.session.get(LOGIN_AT_KEY, now))
    request.session[LOGIN_AT_KEY] = login_at
    remaining = max(1, login_at + int(SESSION_LIFETIME.total_seconds()) - now)
    request.session.set_expiry(remaining)


def start_session(request: HttpRequest, user: User) -> None:
    """Log in: new session key, new CSRF token, 14 day absolute expiry."""
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[LOGIN_AT_KEY] = int(timezone.now().timestamp())
    apply_session_expiry(request)


def invalidate_sessions(user: User, keep_key: str | None = None) -> int:
    """Delete every session of the user except keep_key."""
    removed = 0
    store = SessionStore()
    for session in Session.objects.filter(expire_date__gt=timezone.now()):
        if session.session_key == keep_key:
            continue
        try:
            data = store.decode(session.session_data)
        except Exception:  # corrupt row: not ours to interpret
            continue
        if str(data.get("_auth_user_id")) == str(user.pk):
            session.delete()
            removed += 1
    return removed


def change_password(request: HttpRequest, user: User, new_password: str) -> None:
    user.set_password(new_password)
    user.save(update_fields=["password"])
    update_session_auth_hash(request, user)  # keeps this session, rotates its key
    apply_session_expiry(request)
    invalidate_sessions(user, keep_key=request.session.session_key)
    clear_failures(normalize_email(user.email))

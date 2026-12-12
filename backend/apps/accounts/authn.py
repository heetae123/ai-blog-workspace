"""Password login, rate limiting, session handling (MODULE_CONTRACTS 12.1)."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

from django.contrib.auth import login as django_login
from django.contrib.auth import update_session_auth_hash
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.sessions.backends.db import SessionStore
from django.contrib.sessions.models import Session
from django.db import connection, transaction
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


def _lock_until(
    times: list[datetime], limit: int, lock: timedelta, window: timedelta | None
) -> datetime | None:
    """Replay failures oldest-first. ``limit`` failures (within ``window`` when given) start a
    ``lock``; counting restarts after the lock ends, so one more typo after it does not relock."""
    locked_until: datetime | None = None
    recent: list[datetime] = []
    for at in sorted(times):
        if locked_until is not None and at < locked_until:
            continue  # recorded while locked (concurrent request): not counted
        if locked_until is not None:
            locked_until, recent = None, []
        recent.append(at)
        if window is not None:
            recent = [t for t in recent if at - t <= window]
        if len(recent) >= limit:
            locked_until, recent = at + lock, []
    return locked_until


def check_login_allowed(email: str) -> None:
    """Raise Throttled (429 + Retry-After) while the email or the whole service is locked."""
    now = timezone.now()
    waits: list[float] = []
    overall = list(
        LoginFailure.objects.filter(created_at__gt=now - GLOBAL_WINDOW - GLOBAL_LOCK)
        .order_by("created_at")
        .values_list("created_at", flat=True)[:2000]
    )
    until = _lock_until(overall, GLOBAL_LIMIT, GLOBAL_LOCK, GLOBAL_WINDOW)
    if until is not None and now < until:
        waits.append(_wait_seconds(until))
    # "Consecutive" failures: everything since the last success (success deletes the rows).
    mine = list(
        LoginFailure.objects.filter(email=email)
        .order_by("created_at")
        .values_list("created_at", flat=True)[:2000]
    )
    until = _lock_until(mine, EMAIL_LIMIT, EMAIL_WINDOW, None)
    if until is not None and now < until:
        waits.append(_wait_seconds(until))
    if waits:
        raise Throttled(wait=max(waits))


@contextmanager
def _serialised(email: str) -> Iterator[None]:
    """One login attempt per email at a time, so check -> hash -> record cannot interleave."""
    with transaction.atomic():
        if connection.vendor == "postgresql":
            with connection.cursor() as cur:
                cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", [f"aibw-login:{email}"])
        yield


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
    with _serialised(email):
        check_login_allowed(email)
        user = User.objects.filter(email=email).first()
        ok = _password_matches(user, raw_password)
        good = user is not None and ok and user.is_active
        if good:
            clear_failures(email)
        else:
            record_failure(email)  # committed with the transaction; raised after it ends
    if not good or user is None:
        raise invalid_credentials()
    return user


def reauthenticate(user: User, raw_password: str) -> None:
    """Password re-check for a logged-in user (password change, google_login link)."""
    email = normalize_email(user.email)
    with _serialised(email):
        check_login_allowed(email)
        ok = _password_matches(user, raw_password)
        if ok:
            clear_failures(email)
        else:
            record_failure(email)
    if not ok:
        raise invalid_credentials()


def apply_session_expiry(request: HttpRequest) -> None:
    """Absolute 14 days from login: re-applied after every key rotation (set_expiry)."""
    now = int(timezone.now().timestamp())
    login_at = int(request.session.get(LOGIN_AT_KEY, now))
    request.session[LOGIN_AT_KEY] = login_at
    # An absolute datetime: later session writes by other code cannot push the end date out.
    request.session.set_expiry(datetime.fromtimestamp(login_at, tz=UTC) + SESSION_LIFETIME)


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

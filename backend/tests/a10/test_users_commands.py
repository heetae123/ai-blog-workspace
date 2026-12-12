"""A10-R02 roles and last-admin rule; management commands (create_admin, reset_password)."""

from __future__ import annotations

import io
import uuid
from io import StringIO

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.accounts.interfaces import list_users, update_user
from apps.accounts.models import LoginFailure, User
from apps.accounts.views import account_json
from shared.errors import AppError
from tests.a10.helpers import BASE, PASSWORD, Api, logged_in, make_user
from tests.helpers import assert_error_body, assert_matches, validator


def code_of(exc: pytest.ExceptionInfo[AppError]) -> tuple[str, int]:
    return exc.value.code, exc.value.http_status


# --- update_user / last admin (A10-R02) -----------------------------------------------------


def test_last_admin_cannot_be_demoted_or_deactivated() -> None:
    """A10-R02: the only active ADMIN keeps role and active flag (A10_LAST_ADMIN)."""
    admin = make_user("root@example.com")
    with pytest.raises(AppError) as demote:
        update_user(actor_id=admin.pk, user_id=admin.pk, role="USER")
    assert code_of(demote) == ("A10_LAST_ADMIN", 409)
    with pytest.raises(AppError) as off:
        update_user(actor_id=admin.pk, user_id=admin.pk, active=False)
    assert code_of(off) == ("A10_LAST_ADMIN", 409)
    admin.refresh_from_db()
    assert admin.role == "ADMIN" and admin.is_active


def test_admin_rules_with_two_admins() -> None:
    """A10-R02: with a second admin, demotion works until one admin is left."""
    root = make_user("root@example.com")
    second = make_user("second@example.com")
    with pytest.raises(AppError) as selfoff:  # self-deactivation is never allowed
        update_user(actor_id=root.pk, user_id=root.pk, active=False)
    assert code_of(selfoff) == ("A10_LAST_ADMIN", 409)
    demoted = update_user(actor_id=root.pk, user_id=second.pk, role="USER")
    assert demoted.role == "USER" and not User.objects.get(pk=second.pk).is_staff
    with pytest.raises(AppError) as last:
        update_user(actor_id=root.pk, user_id=root.pk, role="USER")
    assert code_of(last) == ("A10_LAST_ADMIN", 409)
    # promote again, then the former last admin may step down
    update_user(actor_id=root.pk, user_id=second.pk, role="ADMIN")
    assert update_user(actor_id=root.pk, user_id=root.pk, role="USER").role == "USER"
    # an inactive admin does not count as an admin
    update_user(actor_id=second.pk, user_id=root.pk, role="ADMIN")
    update_user(actor_id=second.pk, user_id=root.pk, active=False)
    with pytest.raises(AppError) as again:
        update_user(actor_id=second.pk, user_id=second.pk, role="USER")
    assert code_of(again) == ("A10_LAST_ADMIN", 409)


def test_update_user_validation_and_authorization() -> None:
    """A10-R02: only active admins may act; empty/invalid patches and unknown users fail."""
    admin = make_user("root@example.com")
    member = make_user("member@example.com", admin=False)
    with pytest.raises(AppError) as forbidden:
        update_user(actor_id=member.pk, user_id=member.pk, role="ADMIN")
    assert code_of(forbidden) == ("PERMISSION_DENIED", 403)
    assert User.objects.get(pk=member.pk).role == "USER"
    with pytest.raises(AppError) as empty:
        update_user(actor_id=admin.pk, user_id=member.pk)
    assert code_of(empty) == ("VALIDATION_FAILED", 422)
    with pytest.raises(AppError) as bad_role:
        update_user(actor_id=admin.pk, user_id=member.pk, role="ROOT")
    assert code_of(bad_role) == ("VALIDATION_FAILED", 422)
    with pytest.raises(AppError) as missing:
        update_user(actor_id=admin.pk, user_id=uuid.uuid4(), active=False)
    assert code_of(missing) == ("NOT_FOUND", 404)
    view = update_user(actor_id=admin.pk, user_id=member.pk, active=False)
    assert view.active is False and view.email == member.email


def test_deactivated_user_cannot_log_in_or_keep_session() -> None:
    """A10-R02: update_user(active=False) takes effect on the very next request."""
    admin = make_user("root@example.com")
    api, member = logged_in(make_user("member@example.com", admin=False))
    assert api.get(f"{BASE}/me").status_code == 200
    update_user(actor_id=admin.pk, user_id=member.pk, active=False)
    assert_error_body(api.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    assert_error_body(Api().login(member.email), "A10_INVALID_CREDENTIALS", 401)
    update_user(actor_id=admin.pk, user_id=member.pk, active=True)
    assert Api().login(member.email).status_code == 200


def test_list_users_pages_in_stable_order_and_matches_schema() -> None:
    """A10-R02: keyset pagination covers everyone once; items validate as Account."""
    admin = make_user("root@example.com")
    for i in range(4):
        make_user(f"user{i}@example.com", admin=False)
    seen: list[str] = []
    cursor: str | None = None
    pages = 0
    while True:
        page = list_users(cursor=cursor, limit=2)
        items = [account_json(v) for v in page.items]
        body = {"items": items, "next_cursor": page.next_cursor}
        validator("AccountPage.json").validate(body)
        seen += [i["email"] for i in items]
        pages += 1
        cursor = page.next_cursor
        if cursor is None:
            break
    assert pages == 3 and len(seen) == len(set(seen)) == 5 and seen[0] == admin.email
    for bad_limit in (0, 101):
        with pytest.raises(AppError) as err:
            list_users(cursor=None, limit=bad_limit)
        assert code_of(err) == ("VALIDATION_FAILED", 422)
    with pytest.raises(AppError) as err2:
        list_users(cursor="%%%not-a-cursor", limit=10)
    assert code_of(err2) == ("VALIDATION_FAILED", 422)


def test_account_flags_reflect_password_and_google_link() -> None:
    """A10-R02: has_password / google_login_linked in the Account schema."""
    api, user = logged_in()
    user.set_unusable_password()
    user.save()
    api.client.force_login(user)
    body = assert_matches(api.get(f"{BASE}/me"), "Account.json")
    assert body["has_password"] is False


# --- create_admin ---------------------------------------------------------------------------


def run_command(name: str, password: str, *args: str) -> str:
    import sys
    from unittest import mock

    out = StringIO()
    with mock.patch.object(sys, "stdin", io.StringIO(password + "\n")):
        call_command(name, *args, stdout=out)
    return out.getvalue()


def test_create_admin_reads_password_from_stdin_only() -> None:
    """A10-R01/R02: first admin via the local command; the password is never printed."""
    out = run_command("create_admin", PASSWORD, "--email", "Boss@Example.com")
    user = User.objects.get()
    assert user.email == "boss@example.com" and user.role == "ADMIN" and user.is_superuser
    assert user.check_password(PASSWORD) and PASSWORD not in out
    assert Api().login("boss@example.com").status_code == 200


def test_create_admin_refuses_a_second_user_without_flag() -> None:
    """A10-R02: no public sign-up: a second user needs --allow-additional."""
    make_user("first@example.com")
    with pytest.raises(CommandError, match="allow-additional"):
        run_command("create_admin", PASSWORD, "--email", "second@example.com")
    assert User.objects.count() == 1
    run_command("create_admin", PASSWORD, "--email", "second@example.com", "--allow-additional")
    assert User.objects.count() == 2
    with pytest.raises(CommandError, match="already registered"):
        run_command("create_admin", PASSWORD, "--email", "SECOND@example.com", "--allow-additional")


def test_create_admin_role_user_makes_a_plain_user() -> None:
    """E2E fixture: --role USER creates a non-staff USER without an admin-then-demote step."""
    make_user("first@example.com")
    out = run_command(
        "create_admin",
        PASSWORD,
        "--email",
        "Plain@Example.com",
        "--role",
        "USER",
        "--allow-additional",
    )
    user = User.objects.get(email="plain@example.com")
    assert user.role == "USER" and not user.is_staff and not user.is_superuser and user.is_active
    assert user.check_password(PASSWORD) and PASSWORD not in out
    assert Api().login("plain@example.com").status_code == 200
    with pytest.raises(CommandError, match="allow-additional"):
        run_command("create_admin", PASSWORD, "--email", "other@example.com", "--role", "USER")
    with pytest.raises(CommandError):
        run_command("create_admin", PASSWORD, "--email", "x@example.com", "--role", "OWNER")


@pytest.mark.parametrize("password", ["short", "x" * 129, "12345678901234", ""])
def test_create_admin_enforces_password_policy(password: str) -> None:
    """A10-R01: 12-128 characters plus the Django validators."""
    with pytest.raises(CommandError):
        run_command("create_admin", password, "--email", "boss@example.com")
    assert not User.objects.exists()


def test_create_admin_has_no_password_argument_and_validates_email() -> None:
    """A10-R01: the password cannot be passed as an argument; bad emails are refused."""
    with pytest.raises(CommandError):
        call_command("create_admin", "--email", "boss@example.com", "--password", PASSWORD)
    with pytest.raises(CommandError, match="Invalid email"):
        run_command("create_admin", PASSWORD, "--email", "not-an-email")


# --- reset_password -------------------------------------------------------------------------


def test_reset_password_invalidates_sessions_and_lifts_lock() -> None:
    """A10-R01: reset_password ends every session of the user and clears login failures."""
    api, user = logged_in()
    for _ in range(5):
        Api().login(user.email, "wrong-password-123")
    assert LoginFailure.objects.filter(email=user.email).count() == 5
    new_password = "reset-by-operator-77"
    out = run_command("reset_password", new_password, "--email", user.email.upper())
    assert "1 session(s) invalidated" in out and new_password not in out
    assert not LoginFailure.objects.filter(email=user.email).exists()
    assert_error_body(api.get(f"{BASE}/me"), "AUTH_REQUIRED", 401)
    assert Api().login(user.email, PASSWORD).status_code == 401
    assert Api().login(user.email, new_password).status_code == 200


def test_reset_password_errors() -> None:
    """A10-R01: unknown user and weak password are refused without changes."""
    user = make_user("who@example.com")
    with pytest.raises(CommandError, match="No such user"):
        run_command("reset_password", "another-long-password-1", "--email", "ghost@example.com")
    with pytest.raises(CommandError):
        run_command("reset_password", "short", "--email", user.email)
    user.refresh_from_db()
    assert user.check_password(PASSWORD)

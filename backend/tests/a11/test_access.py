"""A11-R01: ADMIN-only /admin/*, user management and its audit trail."""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest
from django.test import Client

from apps.adminops.models import EventLog
from tests.a11.conftest import client_for
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)

READ_ENDPOINTS = [
    ("/api/v1/admin/health", "Health.json"),
    ("/api/v1/admin/logs", "LogPage.json"),
    ("/api/v1/admin/backups", "BackupPage.json"),
    ("/api/v1/admin/users", "AccountPage.json"),
]


def _patch(client: Client, user_id: Any, body: Any) -> Any:
    return client.patch(
        f"/api/v1/admin/users/{user_id}", data=json.dumps(body), content_type="application/json"
    )


@pytest.mark.parametrize(("path", "schema"), READ_ENDPOINTS)
def test_a11_r01_admin_get_endpoints_are_admin_only(
    path: str, schema: str, anon: Client, user_api: Client, admin_api: Client
) -> None:
    assert_error_body(anon.get(path), "AUTH_REQUIRED", 401)
    assert_error_body(user_api.get(path), "PERMISSION_DENIED", 403)
    assert_matches(admin_api.get(path), schema)


def test_a11_r01_patch_checks_role_before_the_target_exists(
    anon: Client, user_api: Client, admin_api: Client, user: Any
) -> None:
    unknown = uuid.uuid4()
    assert_error_body(_patch(anon, user.pk, {"active": False}), "AUTH_REQUIRED", 401)
    assert_error_body(_patch(user_api, unknown, {"active": False}), "PERMISSION_DENIED", 403)
    assert_error_body(_patch(user_api, user.pk, {"role": "ADMIN"}), "PERMISSION_DENIED", 403)
    assert_error_body(_patch(admin_api, unknown, {"active": False}), "NOT_FOUND", 404)


def test_a11_r01_deactivated_admin_session_is_401(admin: Any, admin2: Any) -> None:
    api = client_for(admin)
    assert api.get("/api/v1/admin/users").status_code == 200
    from apps.accounts.models import User

    User.objects.filter(pk=admin.pk).update(is_active=False)
    assert_error_body(api.get("/api/v1/admin/health"), "AUTH_REQUIRED", 401)


def test_a11_r01_user_list_pages_through_every_account(
    admin_api: Client, admin: Any, user: Any, other: Any
) -> None:
    first = assert_matches(admin_api.get("/api/v1/admin/users?limit=2"), "AccountPage.json")
    assert len(first["items"]) == 2
    assert first["next_cursor"]
    second = assert_matches(
        admin_api.get(f"/api/v1/admin/users?limit=2&cursor={first['next_cursor']}"),
        "AccountPage.json",
    )
    ids = [i["id"] for i in first["items"] + second["items"]]
    assert sorted(ids) == sorted(str(u.pk) for u in (admin, user, other))
    assert second["next_cursor"] is None
    bad = admin_api.get("/api/v1/admin/users?limit=0")
    assert_error_body(bad, "VALIDATION_FAILED", 422)


def test_a11_r01_patch_deactivates_and_audits_changes(
    admin_api: Client, admin: Any, user: Any
) -> None:
    user_session = client_for(user)
    assert user_session.get("/api/v1/jobs").status_code == 200
    body = assert_matches(_patch(admin_api, user.pk, {"active": False}), "Account.json")
    assert body["active"] is False
    assert user_session.get("/api/v1/jobs").status_code == 401  # session invalidated by A10
    audit = EventLog.objects.get(kind="AUDIT", action="admin.users.update")
    assert audit.actor_id == admin.pk
    assert audit.details == {
        "user_id": str(user.pk),
        "changes": {"active": {"from": True, "to": False}},
    }


def test_a11_r01_promote_and_demote_roles(admin_api: Client, user: Any, admin: Any) -> None:
    promoted = assert_matches(_patch(admin_api, user.pk, {"role": "ADMIN"}), "Account.json")
    assert promoted["role"] == "ADMIN"
    demoted = assert_matches(_patch(admin_api, user.pk, {"role": "USER"}), "Account.json")
    assert demoted["role"] == "USER"
    audits = list(EventLog.objects.filter(action="admin.users.update").order_by("id"))
    assert [a.details["changes"]["role"]["to"] for a in audits if a.details] == ["ADMIN", "USER"]


def test_a11_r01_last_admin_and_self_deactivation_rules(
    admin_api: Client, admin: Any, admin2: Any
) -> None:
    # Self-deactivation is always refused, even when another admin exists.
    err = assert_error_body(_patch(admin_api, admin.pk, {"active": False}), "A10_LAST_ADMIN", 409)
    assert err["message"]
    # Demoting the other admin while two exist is fine; then admin is the last one.
    assert_matches(_patch(admin_api, admin2.pk, {"role": "USER"}), "Account.json")
    assert_error_body(_patch(admin_api, admin.pk, {"role": "USER"}), "A10_LAST_ADMIN", 409)
    # Refused changes leave no audit record.
    assert EventLog.objects.filter(action="admin.users.update").count() == 1


def test_a11_r01_last_active_admin_cannot_be_deactivated_by_another_admin(
    admin: Any, admin2: Any
) -> None:
    from apps.accounts.models import User

    api2 = client_for(admin2)
    assert_matches(_patch(api2, admin.pk, {"active": False}), "Account.json")
    User.objects.filter(pk=admin.pk).update(is_active=False)  # admin2 is now the only one
    assert_error_body(_patch(api2, admin2.pk, {"active": False}), "A10_LAST_ADMIN", 409)


@pytest.mark.parametrize(
    "body", [{}, {"role": "OWNER"}, {"active": "yes"}, {"email": "x@example.com"}]
)
def test_a11_r01_patch_validation_is_422(
    admin_api: Client, user: Any, body: dict[str, Any]
) -> None:
    assert_error_body(_patch(admin_api, user.pk, body), "VALIDATION_FAILED", 422)

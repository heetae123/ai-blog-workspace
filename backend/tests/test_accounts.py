import uuid
from io import StringIO

import pytest
from django.core.management import call_command
from django.db import IntegrityError, transaction

from apps.accounts.models import User

pytestmark = pytest.mark.django_db


def test_pk_is_uuid() -> None:
    user = User.objects.create_user(email="a@example.com", password="pw-for-test-1")
    assert isinstance(user.pk, uuid.UUID)
    assert user.role == "USER" and not user.is_staff


def test_create_user_requires_email() -> None:
    with pytest.raises(ValueError):
        User.objects.create_user(email="", password="x")


def test_create_superuser() -> None:
    admin = User.objects.create_superuser(email="root@example.com", password="pw-for-test-1")
    assert admin.role == "ADMIN" and admin.is_staff and admin.is_superuser


def test_no_pending_migrations() -> None:
    out = StringIO()
    call_command("makemigrations", "--check", "--dry-run", stdout=out)


def test_email_lowercased_in_manager_and_save() -> None:
    user = User.objects.create_user(email="  Foo@X.com ", password="pw-for-test-1")
    assert user.email == "foo@x.com"
    user.email = "BAR@X.COM"
    user.save()
    user.refresh_from_db()
    assert user.email == "bar@x.com"


def test_email_case_insensitive_unique() -> None:
    User.objects.create_user(email="foo@x.com", password="pw-for-test-1")
    with pytest.raises(IntegrityError), transaction.atomic():
        User.objects.create_user(email="FOO@x.com", password="pw-for-test-1")


def test_ci_unique_constraint_enforced_by_db() -> None:
    User.objects.create_user(email="foo@x.com", password="pw-for-test-1")
    with pytest.raises(IntegrityError), transaction.atomic():
        # bulk_create bypasses save() normalization, so only the DB constraint can stop this
        User.objects.bulk_create([User(email="FOO@x.com")])


def test_invalid_role_rejected_by_db() -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        User.objects.create_user(email="r@x.com", password="pw-for-test-1", role="HACKER")

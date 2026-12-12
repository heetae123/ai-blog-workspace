import json

import pytest
from django.test import Client

from apps.accounts.models import User
from tests.helpers import assert_error_body

pytestmark = [pytest.mark.django_db, pytest.mark.urls("tests.urls")]


def test_unknown_url_json_404(client: Client) -> None:
    assert_error_body(client.get("/no/such/path"), "NOT_FOUND", 404)


def test_health_post_is_405(client: Client) -> None:
    assert_error_body(client.post("/api/v1/health"), "METHOD_NOT_ALLOWED", 405)


def test_unauthenticated_is_401(client: Client) -> None:
    assert_error_body(client.get("/needs-auth"), "AUTH_REQUIRED", 401)


def test_permission_denied_403(client: Client) -> None:
    assert_error_body(client.get("/denied"), "PERMISSION_DENIED", 403)


def test_validation_422_fields(client: Client) -> None:
    body = assert_error_body(client.get("/invalid"), "VALIDATION_FAILED", 422)
    assert body["details"]["fields"] == {"title": ["required"], "tags": ["bad", "worse"]}


def test_validation_non_field(client: Client) -> None:
    response = client.post("/invalid", data="{}", content_type="application/json")
    body = assert_error_body(response, "VALIDATION_FAILED", 422)
    assert body["details"]["fields"] == {"non_field_errors": ["something is off"]}


def test_malformed_json_400(client: Client) -> None:
    response = client.post("/parse", data="{not json", content_type="application/json")
    assert_error_body(response, "MALFORMED_REQUEST", 400)


def test_unsupported_media_type_415(client: Client) -> None:
    response = client.post("/parse", data="a=b", content_type="application/x-www-form-urlencoded")
    assert_error_body(response, "UNSUPPORTED_MEDIA_TYPE", 415)


def test_app_error_module_code(client: Client) -> None:
    body = assert_error_body(client.get("/module"), "A05_DRIVE_API_TIMEOUT", 504)
    assert body["retryable"] is True and body["details"] == {"x": 1}


def test_unexpected_exception_500_no_leak() -> None:
    client = Client(raise_request_exception=False)
    response = client.get("/boom")
    assert_error_body(response, "INTERNAL_ERROR", 500)
    assert "secret-internal-detail" not in response.content.decode()


def test_non_drf_exception_uses_handler500() -> None:
    client = Client(raise_request_exception=False)
    response = client.get("/plain-boom")
    assert_error_body(response, "INTERNAL_ERROR", 500)
    assert "secret-internal-detail" not in response.content.decode()


def test_csrf_failed_403() -> None:
    user = User.objects.create_user(email="csrf@example.com", password="pw-for-test-1")
    client = Client(enforce_csrf_checks=True)
    client.force_login(user)
    response = client.post("/needs-auth", data="{}", content_type="application/json")
    assert_error_body(response, "CSRF_FAILED", 403)
    assert json.loads(response.content)["retryable"] is False


def test_django_permission_denied_403(client: Client) -> None:
    assert_error_body(client.get("/django-denied"), "PERMISSION_DENIED", 403)


def test_not_acceptable_406(client: Client) -> None:
    response = client.get("/api/v1/health", headers={"Accept": "text/html"})
    assert_error_body(response, "NOT_ACCEPTABLE", 406)


def test_generic_api_exception_keeps_known_status(client: Client) -> None:
    response = client.get("/conflict")
    assert_error_body(response, "REVISION_CONFLICT", 409)
    assert "internal conflict detail" not in response.content.decode()


def test_generic_api_exception_unknown_4xx_is_400(client: Client) -> None:
    response = client.get("/teapot")
    assert_error_body(response, "MALFORMED_REQUEST", 400)
    assert "internal teapot detail" not in response.content.decode()


def test_disallowed_host_returns_json_400(client: Client) -> None:
    response = client.get("/api/v1/health", HTTP_HOST="evil.example")
    assert_error_body(response, "MALFORMED_REQUEST", 400)

"""A10 HTTP views: /auth/* (MODULE_CONTRACTS 12, openapi.yaml)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from django.conf import settings
from django.contrib.auth import logout as django_logout
from django.contrib.auth import password_validation
from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import HttpResponse, HttpResponseRedirect
from django.middleware.csrf import get_token
from rest_framework.authentication import CSRFCheck, SessionAuthentication
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import authn, connections, oauth_flow
from apps.accounts.dto import AccountView, ConnectionView
from apps.accounts.models import User, UserPreferences
from apps.accounts.providers import (
    DEFAULT_CONNECTIONS_PATH,
    DEFAULT_LOGIN_RETURN,
    PATH_TO_KEY,
    ProviderKey,
    valid_return_to,
)
from apps.accounts.serializers import (
    ConnectionStartSerializer,
    LoginSerializer,
    PasswordChangeSerializer,
    PreferencesPatchSerializer,
)
from apps.accounts.users import account_view
from shared.errors import AppError, ErrorCode

logger = logging.getLogger("apps.accounts")

PASSWORD_MIN, PASSWORD_MAX = 12, 128


def iso(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value else None


def account_json(view: AccountView) -> dict[str, Any]:
    return {
        "id": str(view.id),
        "email": view.email,
        "role": view.role,
        "active": view.active,
        "created_at": iso(view.created_at),
        "last_login_at": iso(view.last_login_at),
        "has_password": view.has_password,
        "google_login_linked": view.google_login_linked,
    }


def connection_json(view: ConnectionView) -> dict[str, Any]:
    return {
        "provider": view.provider,
        "connected": view.connected,
        "last_checked_at": iso(view.last_checked_at),
        "status": view.status,
        "account_label": view.account_label,
        "scopes": list(view.scopes),
        "connected_at": iso(view.connected_at),
        "error_code": view.error_code,
    }


def enforce_csrf(request: Request) -> None:
    """CSRF for views that do not use session authentication (anonymous POST such as login)."""

    def dummy_view(_request: Any) -> HttpResponse:
        return HttpResponse()

    check = CSRFCheck(dummy_view)
    check.process_request(request._request)
    reason = check.process_view(request._request, dummy_view, (), {})
    if reason:
        raise AppError.from_code(ErrorCode.CSRF_FAILED)


def provider_from_path(value: str, *, allowed: tuple[str, ...] | None = None) -> ProviderKey:
    if value not in PATH_TO_KEY or (allowed is not None and value not in allowed):
        raise AppError.from_code(ErrorCode.NOT_FOUND)
    return PATH_TO_KEY[value]


def no_store(response: HttpResponse) -> HttpResponse:
    response["Cache-Control"] = "no-store"
    return response


def current_user(request: Request) -> User:
    user = request.user
    assert isinstance(user, User)
    return user


class SessionNoCsrfAuthentication(SessionAuthentication):
    """Reads the session user but leaves CSRF to the view (login, OAuth entry points).

    With no authenticator DRF would overwrite request.user with AnonymousUser.
    """

    def enforce_csrf(self, request: Request) -> None:
        return None


class CsrfView(APIView):
    authentication_classes = [SessionNoCsrfAuthentication]
    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        token = get_token(request._request)
        response = Response({"csrf_token": token, "header_name": "X-CSRFToken"})
        no_store(response)
        return response


class LoginView(APIView):
    authentication_classes = [SessionNoCsrfAuthentication]
    permission_classes = [AllowAny]

    def post(self, request: Request) -> Response:
        enforce_csrf(request)
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        user = authn.authenticate(data["email"], data["password"])
        authn.start_session(request._request, user)
        return Response(account_json(account_view(user)))


class LogoutView(APIView):
    def post(self, request: Request) -> Response:
        django_logout(request._request)
        return Response(status=204)


class MeView(APIView):
    def get(self, request: Request) -> Response:
        return Response(account_json(account_view(current_user(request))))


def validate_new_password(user: User, current: str, new: str) -> None:
    messages: list[str] = []
    if not PASSWORD_MIN <= len(new) <= PASSWORD_MAX:
        messages.append(f"비밀번호는 {PASSWORD_MIN}자 이상 {PASSWORD_MAX}자 이하여야 합니다.")
    elif new == current:
        messages.append("새 비밀번호는 현재 비밀번호와 달라야 합니다.")
    else:
        try:
            password_validation.validate_password(new, user)
        except DjangoValidationError as exc:
            messages.extend(exc.messages)
    if messages:
        raise AppError(
            "A10_PASSWORD_POLICY",
            422,
            "새 비밀번호가 정책에 맞지 않습니다.",
            False,
            {"fields": {"new_password": messages}},
        )


class PasswordView(APIView):
    def post(self, request: Request) -> Response:
        serializer = PasswordChangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = current_user(request)
        current = serializer.validated_data["current_password"]
        new = serializer.validated_data["new_password"]
        authn.reauthenticate(user, current)
        validate_new_password(user, current, new)
        authn.change_password(request._request, user, new)
        return Response(status=204)


def preferences_json(prefs: UserPreferences) -> dict[str, Any]:
    return {
        "theme": prefs.theme,
        "language": prefs.language,
        "font_scale": prefs.font_scale,
        "notifications": prefs.notifications,
    }


class PreferencesView(APIView):
    def get(self, request: Request) -> Response:
        prefs, _ = UserPreferences.objects.get_or_create(user=current_user(request))
        return Response(preferences_json(prefs))

    def patch(self, request: Request) -> Response:
        serializer = PreferencesPatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        prefs, _ = UserPreferences.objects.get_or_create(user=current_user(request))
        for field, value in serializer.validated_data.items():
            setattr(prefs, field, value)
        prefs.save()
        return Response(preferences_json(prefs))


class ConnectionsView(APIView):
    def get(self, request: Request) -> Response:
        items = [connection_json(v) for v in connections.list_views(current_user(request).pk)]
        return Response({"items": items, "next_cursor": None})


class ConnectionStartView(APIView):
    def post(self, request: Request, provider: str) -> Response:
        key = provider_from_path(provider)
        user = current_user(request)
        serializer = ConnectionStartSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if oauth_flow.origin_mismatch(request._request, settings.AIBW_PUBLIC_ORIGIN):
            raise AppError(
                "A10_OAUTH_ORIGIN_MISMATCH",
                422,
                "등록된 주소가 아닌 곳에서 연결을 시작했습니다. 올바른 주소로 다시 접속해 주세요.",
                False,
                {"canonical_origin": settings.AIBW_PUBLIC_ORIGIN},
            )
        flow = oauth_flow.FLOW.CONNECT
        if key == "GOOGLE_LOGIN":
            flow = oauth_flow.FLOW.LINK
            if user.has_usable_password():
                if "current_password" not in data:
                    raise AppError.from_code(
                        ErrorCode.VALIDATION_FAILED,
                        details={"fields": {"current_password": ["현재 비밀번호가 필요합니다."]}},
                    )
                authn.reauthenticate(user, data["current_password"])
        session = request._request.session
        assert session.session_key is not None
        started = oauth_flow.begin(
            provider=key,
            flow=flow,
            user=user,
            session_key=session.session_key,
            return_to=data.get("return_to", DEFAULT_CONNECTIONS_PATH),
        )
        return Response(
            {
                "provider": key,
                "authorization_url": started.authorization_url,
                "expires_at": iso(started.expires_at),
            }
        )


class OAuthLoginStartView(APIView):
    """GET /auth/oauth/google_login/start: unauthenticated sign-in only (top-level navigation)."""

    authentication_classes = [SessionNoCsrfAuthentication]
    permission_classes = [AllowAny]

    def get(self, request: Request, provider: str) -> HttpResponse:
        provider_from_path(provider, allowed=("google_login",))
        django_request = request._request
        if django_request.headers.get("Sec-Fetch-Site") == "cross-site":
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
        return_to = request.query_params.get("return_to", DEFAULT_LOGIN_RETURN)
        if not valid_return_to(return_to):
            raise AppError.from_code(
                ErrorCode.VALIDATION_FAILED,
                details={
                    "fields": {"return_to": ["같은 사이트의 화면 경로만 사용할 수 있습니다."]}
                },
            )
        if django_request.user.is_authenticated:
            return no_store(HttpResponseRedirect(return_to))
        if oauth_flow.origin_mismatch(django_request, settings.AIBW_PUBLIC_ORIGIN):
            return no_store(HttpResponseRedirect("/login?error=A10_OAUTH_ORIGIN_MISMATCH"))
        session = django_request.session
        if session.session_key is None:
            session.create()
        assert session.session_key is not None
        started = oauth_flow.begin(
            provider="GOOGLE_LOGIN",
            flow=oauth_flow.FLOW.LOGIN,
            user=None,
            session_key=session.session_key,
            return_to=return_to,
        )
        return no_store(HttpResponseRedirect(started.authorization_url))


class OAuthCallbackView(APIView):
    authentication_classes = [SessionNoCsrfAuthentication]
    permission_classes = [AllowAny]

    def get(self, request: Request, provider: str) -> HttpResponse:
        # 12.2: every outcome is a 302 to a same-origin screen path, never a JSON error.
        django_request = request._request
        try:
            if provider not in PATH_TO_KEY:
                location = oauth_flow.callback_fallback(
                    django_request, provider, oauth_flow.STATE_INVALID
                )
            elif not (state := request.query_params.get("state")):
                location = oauth_flow.callback_fallback(
                    django_request, provider, oauth_flow.STATE_INVALID
                )
            else:
                location = oauth_flow.handle_callback(
                    django_request,
                    provider,
                    state=state,
                    code=request.query_params.get("code"),
                    error=request.query_params.get("error"),
                )
        except Exception:
            logger.exception("oauth callback failed", extra={"action": "a10_oauth_callback"})
            location = oauth_flow.callback_fallback(
                django_request, provider, oauth_flow.EXCHANGE_FAILED
            )
        response = HttpResponseRedirect(location)
        response["Referrer-Policy"] = "no-referrer"
        return no_store(response)


class ConnectionDetailView(APIView):
    def delete(self, request: Request, provider: str) -> Response:
        connections.disconnect(current_user(request), provider_from_path(provider))
        return Response(status=204)

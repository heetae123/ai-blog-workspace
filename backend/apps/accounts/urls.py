"""A10 HTTP routes under /api/v1/ (owned by A10)."""

from django.urls import URLPattern, URLResolver, path

from apps.accounts import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("auth/csrf", views.CsrfView.as_view(), name="auth-csrf"),
    path("auth/login", views.LoginView.as_view(), name="auth-login"),
    path("auth/logout", views.LogoutView.as_view(), name="auth-logout"),
    path("auth/me", views.MeView.as_view(), name="auth-me"),
    path("auth/password", views.PasswordView.as_view(), name="auth-password"),
    path("auth/preferences", views.PreferencesView.as_view(), name="auth-preferences"),
    path("auth/connections", views.ConnectionsView.as_view(), name="auth-connections"),
    path(
        "auth/connections/<str:provider>/start",
        views.ConnectionStartView.as_view(),
        name="auth-connection-start",
    ),
    path(
        "auth/connections/<str:provider>",
        views.ConnectionDetailView.as_view(),
        name="auth-connection-detail",
    ),
    path(
        "auth/oauth/<str:provider>/start",
        views.OAuthLoginStartView.as_view(),
        name="auth-oauth-start",
    ),
    path(
        "auth/oauth/<str:provider>/callback",
        views.OAuthCallbackView.as_view(),
        name="auth-oauth-callback",
    ),
]

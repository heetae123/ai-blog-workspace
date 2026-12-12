"""A07 HTTP routes under /api/v1/ (owned by A07)."""

from django.urls import URLPattern, URLResolver, path

from apps.publish import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("publish/settings", views.SettingsView.as_view(), name="publish-settings"),
    path("publish/repositories", views.RepositoriesView.as_view(), name="publish-repositories"),
    path("publish/previews", views.PreviewCreateView.as_view(), name="publish-previews"),
    path("publish/previews/<uuid:id>", views.PreviewDetailView.as_view(), name="publish-preview"),
    path("publish/status", views.StatusView.as_view(), name="publish-status"),
    path("publish/status/refresh", views.RefreshView.as_view(), name="publish-refresh"),
    path("publish/summary", views.SummaryView.as_view(), name="publish-summary"),
    path("publish/history", views.HistoryView.as_view(), name="publish-history"),
    path("publish/remote", views.RemoteView.as_view(), name="publish-remote"),
]

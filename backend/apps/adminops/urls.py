"""A11 HTTP routes under /api/v1/ (owned by A11)."""

from django.urls import URLPattern, URLResolver, path

from apps.adminops import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("admin/health", views.HealthView.as_view(), name="admin-health"),
    path(
        "admin/health/<str:process>/maintenance",
        views.ProcessMaintenanceView.as_view(),
        name="admin-process-maintenance",
    ),
    path("admin/logs", views.LogListView.as_view(), name="admin-logs"),
    path("admin/backups", views.BackupListView.as_view(), name="admin-backups"),
    path("admin/users", views.UserListView.as_view(), name="admin-users"),
    path("admin/users/<uuid:id>", views.UserDetailView.as_view(), name="admin-users-detail"),
    path("notifications", views.NotificationListView.as_view(), name="notifications"),
    path(
        "notifications/read-all",
        views.NotificationReadAllView.as_view(),
        name="notifications-read-all",
    ),
    path(
        "notifications/<uuid:id>/read",
        views.NotificationReadView.as_view(),
        name="notifications-read",
    ),
]

"""A05 HTTP routes under /api/v1/ (owned by A05)."""

from django.urls import URLPattern, URLResolver, path

from apps.drive import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("storage/drive/status", views.DriveStatusView.as_view(), name="drive-status"),
    path("storage/drive/folder", views.DriveFolderView.as_view(), name="drive-folder"),
    path("posts/<uuid:id>/versions", views.VersionListView.as_view(), name="post-versions"),
    path(
        "posts/<uuid:id>/versions/<int:revision>",
        views.VersionDetailView.as_view(),
        name="post-version",
    ),
    path(
        "posts/<uuid:id>/versions/<int:revision>/restore",
        views.VersionRestoreView.as_view(),
        name="post-version-restore",
    ),
    path("posts/<uuid:id>/drive/remote", views.DriveRemoteView.as_view(), name="post-drive-remote"),
]

"""A06 HTTP routes under /api/v1/ (owned by A06)."""

from django.urls import URLPattern, URLResolver, path

from apps.assets import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("assets", views.AssetListView.as_view(), name="assets"),
    path("assets/<uuid:id>", views.AssetDetailView.as_view(), name="asset"),
    path("assets/<uuid:id>/restore", views.AssetRestoreView.as_view(), name="asset-restore"),
    path("assets/<uuid:id>/usage", views.AssetUsageView.as_view(), name="asset-usage"),
    path("assets/<uuid:id>/download", views.AssetDownloadView.as_view(), name="asset-download"),
    path("references", views.ReferenceListView.as_view(), name="references"),
    path("references/<uuid:id>", views.ReferenceDetailView.as_view(), name="reference"),
    path(
        "posts/<uuid:id>/references",
        views.PostReferenceListView.as_view(),
        name="post-references",
    ),
    path(
        "posts/<uuid:id>/references/<uuid:reference_id>",
        views.PostReferenceDetailView.as_view(),
        name="post-reference",
    ),
]

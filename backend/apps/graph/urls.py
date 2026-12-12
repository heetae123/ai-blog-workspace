"""A08 HTTP routes under /api/v1/ (owned by A08)."""

from django.urls import URLPattern, URLResolver, path

from apps.graph import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("graph", views.GraphView.as_view(), name="graph"),
    path("graph/relations", views.RelationListView.as_view(), name="graph-relations"),
    path("graph/relations/<uuid:id>", views.RelationDetailView.as_view(), name="graph-relation"),
]

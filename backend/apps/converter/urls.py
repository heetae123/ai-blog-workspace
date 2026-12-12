"""A04 HTTP routes under /api/v1/ (owned by A04)."""

from django.urls import URLPattern, URLResolver, path

from apps.converter import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("convert", views.ConvertView.as_view(), name="convert"),
]

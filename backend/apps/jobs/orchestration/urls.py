"""A09-Orchestration routes under /api/v1/ (included from ``apps/jobs/urls.py``)."""

from django.urls import URLPattern, URLResolver, path

from apps.jobs.orchestration import views

urlpatterns: list[URLPattern | URLResolver] = [
    path(
        "posts/<uuid:id>/deletion-plan",
        views.PostDeletionPlanView.as_view(),
        name="post-deletion-plan",
    ),
]

"""A09 HTTP routes under /api/v1/ (owned by A09)."""

from django.urls import URLPattern, URLResolver, include, path

from apps.jobs import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("jobs", views.JobListView.as_view(), name="jobs"),
    path("jobs/summary", views.JobSummaryView.as_view(), name="jobs-summary"),
    path("jobs/<uuid:id>", views.JobDetailView.as_view(), name="jobs-detail"),
    path("jobs/<uuid:id>/retry", views.JobRetryView.as_view(), name="jobs-retry"),
    path("jobs/<uuid:id>/cancel", views.JobCancelView.as_view(), name="jobs-cancel"),
    path("jobs/<uuid:id>/resolve", views.JobResolveView.as_view(), name="jobs-resolve"),
    path("", include("apps.jobs.orchestration.urls")),  # A09-Orchestration (19.1)
]

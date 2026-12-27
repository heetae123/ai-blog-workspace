from django.urls import include, path

from shared.health import HealthView

handler400 = "shared.errors.handler400"
handler403 = "shared.errors.handler403"
handler404 = "shared.errors.handler404"
handler500 = "shared.errors.handler500"

urlpatterns = [
    path("api/v1/health", HealthView.as_view(), name="health"),
    path("api/v1/", include("apps.accounts.urls")),  # A10
    path("api/v1/", include("apps.posts.urls")),  # A03
    path("api/v1/", include("apps.converter.urls")),  # A04
    path("api/v1/", include("apps.drive.urls")),  # A05
    path("api/v1/", include("apps.assets.urls")),  # A06
    path("api/v1/", include("apps.publish.urls")),  # A07
    path("api/v1/", include("apps.graph.urls")),  # A08
    path("api/v1/", include("apps.jobs.urls")),  # A09
    path("api/v1/", include("apps.adminops.urls")),  # A11
    path("api/v1/", include("apps.ask.urls")),  # A13
]

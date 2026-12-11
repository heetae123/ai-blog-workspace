from django.urls import path

from shared.health import HealthView

handler400 = "shared.errors.handler400"
handler403 = "shared.errors.handler403"
handler404 = "shared.errors.handler404"
handler500 = "shared.errors.handler500"

urlpatterns = [
    path("api/v1/health", HealthView.as_view(), name="health"),
]

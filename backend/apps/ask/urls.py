"""A13 HTTP routes under /api/v1/ (owned by A13)."""

from django.urls import URLPattern, URLResolver, path

from apps.ask import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("ask", views.AskView.as_view(), name="ask"),
    path("ask/ready", views.ReadyView.as_view(), name="ask-ready"),
    path("ask/answers/<uuid:id>", views.AnswerView.as_view(), name="ask-answer"),
    path("ask/conversations", views.ConversationsView.as_view(), name="ask-conversations"),
    path("ask/conversations/<uuid:id>", views.ConversationView.as_view(), name="ask-conversation"),
    path("ask/scene", views.SceneView.as_view(), name="ask-scene"),
    path("ask/scenes/<str:name>", views.FixedSceneView.as_view(), name="ask-fixed-scene"),
]

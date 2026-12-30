"""A13 HTTP routes under /api/v1/ (owned by A13)."""

from django.urls import URLPattern, URLResolver, path

from apps.ask import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("ask", views.AskView.as_view(), name="ask"),
    path("ask/ready", views.ReadyView.as_view(), name="ask-ready"),
    path("ask/answers/<uuid:id>", views.AnswerView.as_view(), name="ask-answer"),
    path("ask/conversations", views.ConversationsView.as_view(), name="ask-conversations"),
    path("ask/conversations/<uuid:id>", views.ConversationView.as_view(), name="ask-conversation"),
    path("ask/rags", views.RagsView.as_view(), name="ask-rags"),
    path("ask/rags/<uuid:id>", views.RagView.as_view(), name="ask-rag"),
    path("ask/setting", views.SettingView.as_view(), name="ask-setting"),
    path("ask/lab/answer", views.LabAnswersView.as_view(), name="ask-lab-answers"),
    path("ask/lab/answers/<uuid:id>", views.LabAnswerView.as_view(), name="ask-lab-answer"),
    path("ask/lab/try", views.LabTryView.as_view(), name="ask-lab-try"),
    path("ask/lab/exam", views.LabExamView.as_view(), name="ask-lab-exam"),
]

"""A03 HTTP routes under /api/v1/ (owned by A03)."""

from django.urls import URLPattern, URLResolver, path

from apps.posts import views

urlpatterns: list[URLPattern | URLResolver] = [
    path("posts", views.PostListView.as_view(), name="posts"),
    path("posts/<uuid:id>", views.PostDetailView.as_view(), name="posts-detail"),
    path("posts/<uuid:id>/restore", views.PostRestoreView.as_view(), name="posts-restore"),
    path("posts/<uuid:id>/duplicate", views.PostDuplicateView.as_view(), name="posts-duplicate"),
    path("posts/<uuid:id>/draft", views.PostDraftView.as_view(), name="posts-draft"),
    path("posts/<uuid:id>/document", views.PostDocumentView.as_view(), name="posts-document"),
    path("imports/markdown", views.ImportMarkdownView.as_view(), name="imports-markdown"),
    path("dashboard", views.DashboardView.as_view(), name="dashboard"),
    path("categories", views.CategoryListView.as_view(), name="categories"),
    path("categories/<uuid:id>", views.CategoryDetailView.as_view(), name="categories-detail"),
    path("tags", views.TagListView.as_view(), name="tags"),
    path("tags/<uuid:id>", views.TagDetailView.as_view(), name="tags-detail"),
]

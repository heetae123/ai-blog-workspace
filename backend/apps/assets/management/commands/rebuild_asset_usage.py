"""``python manage.py rebuild_asset_usage [--email <email>]``: recompute usage records from the
post bodies (MODULE_CONTRACTS 15.5). Run after the first A06 deployment and after
``rebuild_posts_from_drive``."""

from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.assets.usage import SINK
from apps.posts import interfaces as posts
from shared.errors import AppError


class Command(BaseCommand):
    help = "Rebuild asset usage records from post bodies (all users, or --email)."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--email", help="Only this user.")

    def handle(self, *args: Any, **options: Any) -> None:
        users = get_user_model().objects.all()
        if options.get("email"):
            users = users.filter(email__iexact=options["email"])
            if not users.exists():
                raise CommandError("해당 이메일의 사용자가 없습니다.")
        done = skipped = 0
        for user in users:
            for post in posts.list_post_summaries(user.pk, include_trashed=True):
                try:
                    asset_ids = posts.post_asset_ids(user.pk, post.id)
                except AppError:
                    skipped += 1
                    continue
                SINK.record_usage(user.pk, post.id, post.revision, asset_ids)
                done += 1
        self.stdout.write(f"rebuild_asset_usage finished: {done} post(s), {skipped} skipped")

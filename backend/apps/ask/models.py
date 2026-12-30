"""A13 tables (MODULE_CONTRACTS 22.1): what was asked and answered, as conversations, and the RAGs
that somebody has made in the lab (22.12).

An answer is kept as it was given, with the pieces of the posts it came from. When such a post is
deleted for good, ``interfaces.forget_post`` takes them out again."""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class Conversation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    title = models.CharField(max_length=200)  # the first question
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)  # when something was asked last

    class Meta:
        indexes = [models.Index(fields=["owner", "-updated_at", "-id"], name="ask_conv_list")]


class Turn(models.Model):
    """A question and its answer. The id is the one the RAG service gave to the answer."""

    id = models.UUIDField(primary_key=True, editable=False)
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="turns")
    question = models.CharField(max_length=200)
    asked_at = models.DateTimeField(default=timezone.now)
    # AskAnswer.json when it is DONE, but for conversation_id. None: not finished, given up or lost.
    answer = models.JSONField(null=True, blank=True)
    # The answer came from a post that has been deleted for good, and went with it.
    forgotten = models.BooleanField(default=False)
    # How it was asked (rags.InUse). Of the RAG a copy is kept: it may be renamed or deleted later.
    # The default is one of the database, too: an older version, that a failed release goes back to,
    # does not know the column.
    with_posts = models.BooleanField(default=True, db_default=True)
    rag = models.JSONField(null=True, blank=True)  # AskRag.json. None: the basic one

    class Meta:
        indexes = [models.Index(fields=["conversation", "-asked_at", "-id"], name="ask_turn_list")]


class RagProfile(models.Model):
    """Settings of the lab under a name. They never change, so what was approved is what answers."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    name = models.CharField(max_length=30)
    recipe = models.JSONField()  # LabRecipe.json
    created_at = models.DateTimeField(default=timezone.now)
    approved_at = models.DateTimeField(null=True, blank=True)  # None: answers nothing yet

    class Meta:
        constraints = [models.UniqueConstraint(fields=["owner", "name"], name="ask_rag_name")]


class AskSetting(models.Model):
    """How questions are answered. Without a row: from the posts, with the basic RAG."""

    owner = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, primary_key=True, related_name="+"
    )
    with_posts = models.BooleanField(default=True)
    chosen = models.ForeignKey(
        RagProfile, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )

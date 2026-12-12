"""A09-Orchestration HTTP views."""

from __future__ import annotations

import uuid
from typing import cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.jobs.orchestration import plan


class PostDeletionPlanView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(plan.build_plan(cast(uuid.UUID, request.user.pk), id))

"""Request validation for the /jobs endpoints (JobRequest, JobResolve, list query)."""

from __future__ import annotations

import uuid
from typing import Any

from rest_framework import serializers

from apps.jobs import states
from apps.jobs.errors import validation_failed
from apps.jobs.interfaces import DECISIONS, JOB_KINDS, JobRequestData

_SHA256 = r"^[a-f0-9]{64}$"


class _StrictSerializer(serializers.Serializer[Any]):
    """additionalProperties: false."""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = set(data) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {name: ["허용되지 않는 필드입니다."] for name in sorted(unknown)}
                )
        return super().to_internal_value(data)


class JobRequestSerializer(_StrictSerializer):
    kind = serializers.ChoiceField(choices=list(JOB_KINDS))
    idempotency_key = serializers.UUIDField()
    post_id = serializers.UUIDField(required=False)
    asset_id = serializers.UUIDField(required=False)
    revision = serializers.IntegerField(required=False, min_value=0, max_value=2**63 - 1)
    destination_id = serializers.CharField(required=False, max_length=255)
    approved_preview_hash = serializers.RegexField(_SHA256, required=False)
    approved_asset_ids = serializers.ListField(child=serializers.UUIDField(), required=False)
    approved_paths = serializers.ListField(
        child=serializers.CharField(min_length=1), required=False, min_length=1
    )
    content_hash = serializers.RegexField(_SHA256, required=False)
    confirm_token = serializers.CharField(required=False, min_length=32, max_length=128)

    def validate_approved_paths(self, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise serializers.ValidationError("중복된 경로가 있습니다.")
        return value

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if "confirm_token" in attrs and attrs["kind"] != "POST_DELETE":
            raise serializers.ValidationError(
                {"confirm_token": ["POST_DELETE에서만 사용할 수 있습니다."]}
            )
        if attrs["kind"] == "GITHUB_PUBLISH" and "approved_asset_ids" not in attrs:
            # An explicit (possibly empty) list is required: the user confirmed the public files.
            raise serializers.ValidationError(
                {"approved_asset_ids": ["GITHUB_PUBLISH에는 필수입니다."]}
            )
        return attrs

    def to_request(self) -> JobRequestData:
        data = self.validated_data
        return JobRequestData(
            kind=data["kind"],
            idempotency_key=data["idempotency_key"],
            post_id=data.get("post_id"),
            asset_id=data.get("asset_id"),
            revision=data.get("revision"),
            content_hash=data.get("content_hash"),
            destination_id=data.get("destination_id"),
            approved_preview_hash=data.get("approved_preview_hash"),
            approved_asset_ids=tuple(data.get("approved_asset_ids", ())),
            approved_paths=tuple(data.get("approved_paths", ())),
            confirm_token=data.get("confirm_token"),
        )


class JobResolveSerializer(_StrictSerializer):
    decision = serializers.ChoiceField(choices=list(DECISIONS))
    review_token = serializers.CharField(min_length=16, max_length=128)
    idempotency_key = serializers.UUIDField()


def parse_list_query(params: Any) -> dict[str, Any]:
    """Validate GET /jobs query parameters; 422 VALIDATION_FAILED on bad values."""
    errors: dict[str, list[str]] = {}
    out: dict[str, Any] = {"scope": "mine", "limit": 20}

    def pick(name: str, allowed: tuple[str, ...]) -> None:
        value = params.get(name)
        if value in (None, ""):
            return
        if value not in allowed:
            errors[name] = [f"허용되는 값: {', '.join(allowed)}"]
        else:
            out[name] = value

    pick("state", states.ALL_STATES)
    pick("kind", JOB_KINDS)
    pick("scope", ("mine", "all"))
    raw_post = params.get("post_id")
    if raw_post:
        try:
            out["post_id"] = uuid.UUID(raw_post)
        except ValueError:
            errors["post_id"] = ["올바른 UUID가 아닙니다."]
    raw_limit = params.get("limit")
    if raw_limit not in (None, ""):
        try:
            limit = int(raw_limit)
        except ValueError:
            limit = 0
        if not 1 <= limit <= 100:
            errors["limit"] = ["1 이상 100 이하의 정수여야 합니다."]
        else:
            out["limit"] = limit
    if params.get("cursor"):
        out["cursor"] = params["cursor"]
    if errors:
        raise validation_failed(errors)
    return out

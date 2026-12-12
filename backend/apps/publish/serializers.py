"""Request validation (schemas PublishSettingsWrite, PublishPreviewRequest, PublishRefresh)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

_UNKNOWN = "허용되지 않은 필드입니다."
OWNER = r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\Z"
REPO = r"^(?!\.{1,2}\Z)[A-Za-z0-9._-]{1,100}\Z"
BRANCH = r"^(?![/.-])(?!.*(\.\.|//|@\{|\.lock(/|$)))[A-Za-z0-9._/-]+(?<![/.])\Z"
DIR = r"^\Z|^(?![/.])(?!.*(//|/\.))[A-Za-z0-9._/-]+(?<!/)\Z"


class StrictSerializer(serializers.Serializer[Any]):
    """additionalProperties: false"""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = {str(k): [_UNKNOWN] for k in data if k not in self.fields}
            if unknown:
                raise serializers.ValidationError(unknown)
        return super().to_internal_value(data)


class PublishSettingsWriteSerializer(StrictSerializer):
    owner = serializers.RegexField(OWNER, max_length=39)
    repo = serializers.RegexField(REPO, max_length=100)
    branch = serializers.RegexField(BRANCH, min_length=1, max_length=200)
    posts_dir = serializers.RegexField(DIR, max_length=200, allow_blank=True, trim_whitespace=False)
    assets_dir = serializers.RegexField(
        DIR, max_length=200, allow_blank=True, trim_whitespace=False
    )
    mode = serializers.ChoiceField(["DIRECT", "PR"])
    profile = serializers.ChoiceField(["GITHUB_REPOSITORY_VIEW"], required=False)


class PublishPreviewRequestSerializer(StrictSerializer):
    post_id = serializers.UUIDField()
    revision = serializers.IntegerField(min_value=1)


class PublishRefreshSerializer(StrictSerializer):
    post_id = serializers.UUIDField()
    destination_id = serializers.UUIDField(required=False)

"""Request bodies (schemas AssetPatch, ReferenceWrite, ReferencePatch, ReferenceLink)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

TARGET_FIELDS = ("asset_id", "url", "drive_file_id")
TARGET_OF_TYPE = {"FILE": "asset_id", "URL": "url", "DRIVE_FILE": "drive_file_id"}


class StrictSerializer(serializers.Serializer):
    """additionalProperties: false."""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({k: ["알 수 없는 필드입니다."] for k in unknown})
        return super().to_internal_value(data)


class AssetPatchSerializer(StrictSerializer):
    title = serializers.CharField(min_length=1, max_length=255)


class ReferenceTextMixin(serializers.Serializer):
    source = serializers.CharField(  # type: ignore[assignment]  # shadows Field.source
        max_length=300, allow_blank=True, required=False
    )
    author = serializers.CharField(max_length=200, allow_blank=True, required=False)
    note = serializers.CharField(max_length=2000, allow_blank=True, required=False)


class ReferenceWriteSerializer(StrictSerializer, ReferenceTextMixin):
    type = serializers.ChoiceField(choices=["FILE", "URL", "DRIVE_FILE"])
    title = serializers.CharField(min_length=1, max_length=300)
    asset_id = serializers.UUIDField(required=False)
    url = serializers.CharField(max_length=2000, required=False)
    drive_file_id = serializers.RegexField(r"^[A-Za-z0-9_-]{10,128}$", required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        wanted = TARGET_OF_TYPE[attrs["type"]]
        problems: dict[str, list[str]] = {}
        if wanted not in attrs:
            problems[wanted] = [f"{attrs['type']} 자료에는 이 값이 필요합니다."]
        for name in TARGET_FIELDS:
            if name != wanted and name in attrs:
                problems[name] = [f"{attrs['type']} 자료에는 이 값을 쓸 수 없습니다."]
        if problems:
            raise serializers.ValidationError(problems)
        return attrs


class ReferencePatchSerializer(StrictSerializer, ReferenceTextMixin):
    title = serializers.CharField(min_length=1, max_length=300, required=False)
    url = serializers.CharField(max_length=2000, required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not attrs:
            raise serializers.ValidationError(
                {"non_field_errors": ["바꿀 값이 하나는 필요합니다."]}
            )
        return attrs


class ReferenceLinkSerializer(StrictSerializer):
    reference_id = serializers.UUIDField()

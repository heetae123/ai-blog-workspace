"""Request validation (schemas RelationWrite, RelationPatch)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

from apps.graph.constants import TYPES

_UNKNOWN = "허용되지 않은 필드입니다."


class _Strict(serializers.Serializer[Any]):
    """additionalProperties: false"""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = {str(k): [_UNKNOWN] for k in data if k not in self.fields}
            if unknown:
                raise serializers.ValidationError(unknown)
        return super().to_internal_value(data)


def _label() -> Any:
    return serializers.CharField(
        max_length=50, allow_null=True, allow_blank=True, required=False, trim_whitespace=True
    )


def _note() -> Any:
    return serializers.CharField(
        max_length=500, allow_null=True, allow_blank=True, required=False, trim_whitespace=True
    )


class RelationWriteSerializer(_Strict):
    source_id = serializers.UUIDField()
    target_id = serializers.UUIDField()
    type = serializers.ChoiceField(choices=list(TYPES))
    label = _label()
    note = _note()


class RelationPatchSerializer(_Strict):
    type = serializers.ChoiceField(choices=list(TYPES), required=False)
    label = _label()
    note = _note()
    reverse = serializers.BooleanField(required=False)

    def validate_reverse(self, value: bool) -> bool:
        if value is not True:
            raise serializers.ValidationError("reverse는 true만 보낼 수 있습니다.")
        return value

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not attrs:
            raise serializers.ValidationError({"non_field_errors": ["변경할 필드가 필요합니다."]})
        return attrs

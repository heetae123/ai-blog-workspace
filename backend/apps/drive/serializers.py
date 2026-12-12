"""Request validation (schemas DriveFolderWrite, VersionMark, VersionRestore)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

_UNKNOWN = "허용되지 않은 필드입니다."


class StrictSerializer(serializers.Serializer[Any]):
    """additionalProperties: false"""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = {str(k): [_UNKNOWN] for k in data if k not in self.fields}
            if unknown:
                raise serializers.ValidationError(unknown)
        return super().to_internal_value(data)


class DriveFolderWriteSerializer(StrictSerializer):
    name = serializers.RegexField(r"^[^/\\]+$", min_length=1, max_length=100, trim_whitespace=False)
    recreate = serializers.BooleanField(required=False, default=False)


class VersionMarkSerializer(StrictSerializer):
    revision = serializers.IntegerField(min_value=0)
    note = serializers.CharField(max_length=200, allow_blank=True, required=False, default="")
    idempotency_key = serializers.UUIDField()


class VersionRestoreSerializer(StrictSerializer):
    base_revision = serializers.IntegerField(min_value=0)
    preserve_current = serializers.BooleanField(required=False, default=True)
    idempotency_key = serializers.UUIDField()

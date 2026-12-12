"""Request validation (schemas PostCreate, PostPatch, PostDuplicate, DraftWrite, ...)."""

from __future__ import annotations

import re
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


def _tag_ids() -> Any:
    return serializers.ListField(child=serializers.UUIDField(), max_length=20, required=False)


class PostCreateSerializer(StrictSerializer):
    title = serializers.CharField(
        allow_blank=True, trim_whitespace=False, required=False, default=""
    )
    category_id = serializers.UUIDField(allow_null=True, required=False, default=None)
    tag_ids = _tag_ids()
    idempotency_key = serializers.UUIDField()

    def validate_tag_ids(self, value: list[Any]) -> list[Any]:
        if len(set(value)) != len(value):
            raise serializers.ValidationError("태그가 중복되었습니다.")
        return value


class PostPatchSerializer(StrictSerializer):
    title = serializers.CharField(allow_blank=True, trim_whitespace=False, required=False)
    slug = serializers.CharField(min_length=1, max_length=80, trim_whitespace=False, required=False)
    category_id = serializers.UUIDField(allow_null=True, required=False)
    tag_ids = _tag_ids()
    editing_state = serializers.ChoiceField(choices=["DRAFT", "ACTIVE"], required=False)
    favorite = serializers.BooleanField(required=False)
    archived = serializers.BooleanField(required=False)
    base_revision = serializers.IntegerField(min_value=0, required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        keys = set(attrs) - {"base_revision"}
        if not keys:
            raise serializers.ValidationError({"non_field_errors": ["변경할 필드가 필요합니다."]})
        if keys & {"title", "slug", "category_id", "tag_ids"} and "base_revision" not in attrs:
            raise serializers.ValidationError({"base_revision": ["base_revision이 필요합니다."]})
        if "tag_ids" in attrs and len(set(attrs["tag_ids"])) != len(attrs["tag_ids"]):
            raise serializers.ValidationError({"tag_ids": ["태그가 중복되었습니다."]})
        return attrs


class PostDuplicateSerializer(StrictSerializer):
    idempotency_key = serializers.UUIDField()


class DraftWriteSerializer(StrictSerializer):
    base_revision = serializers.IntegerField(min_value=0)
    document = serializers.DictField()
    idempotency_key = serializers.UUIDField()


class MarkdownImportSerializer(StrictSerializer):
    filename = serializers.CharField(max_length=255)
    markdown = serializers.CharField(allow_blank=True, trim_whitespace=False)
    category_id = serializers.UUIDField(allow_null=True, required=False, default=None)
    approved_source_hash = serializers.RegexField(r"^[a-f0-9]{64}$", required=False)
    idempotency_key = serializers.UUIDField()
    title = serializers.CharField(min_length=1, max_length=250, required=False)
    tag_ids = _tag_ids()

    def validate_filename(self, value: str) -> str:
        if not re.search(r"\.(md|markdown)$", value, re.IGNORECASE):
            raise serializers.ValidationError("파일 확장자는 .md 또는 .markdown이어야 합니다.")
        return value


class CategoryWriteSerializer(StrictSerializer):
    name = serializers.CharField(min_length=1, max_length=100, trim_whitespace=False)
    parent_id = serializers.UUIDField(allow_null=True, required=False, default=None)


class CategoryPatchSerializer(StrictSerializer):
    name = serializers.CharField(
        min_length=1, max_length=100, trim_whitespace=False, required=False
    )
    parent_id = serializers.UUIDField(allow_null=True, required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not attrs:
            raise serializers.ValidationError({"non_field_errors": ["변경할 필드가 필요합니다."]})
        return attrs


class TagWriteSerializer(StrictSerializer):
    name = serializers.CharField(min_length=1, max_length=100, trim_whitespace=False)

"""Request validation (schemas AskWrite, AskSceneRequest; the queries of the conversations)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

MAX_QUESTION = 200


class _Strict(serializers.Serializer[Any]):
    """additionalProperties: false"""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = {str(k): ["허용되지 않은 필드입니다."] for k in data if k not in self.fields}
            if unknown:
                raise serializers.ValidationError(unknown)
        return super().to_internal_value(data)


class _Question(serializers.CharField):
    def __init__(self, **kwargs: Any) -> None:
        super().__init__(max_length=MAX_QUESTION, trim_whitespace=True, **kwargs)

    def to_internal_value(self, data: Any) -> str:
        text = super().to_internal_value(data)
        try:
            text.encode()
        except UnicodeEncodeError as exc:  # one half of a surrogate pair
            raise serializers.ValidationError("읽을 수 없는 글자가 있습니다.") from exc
        return text


class AskSerializer(_Strict):
    question = _Question()
    instead_of = serializers.UUIDField(required=False)
    conversation_id = serializers.UUIDField(required=False)


class ConversationListSerializer(_Strict):
    limit = serializers.IntegerField(min_value=1, max_value=100, default=20)
    cursor = serializers.CharField(max_length=500, required=False)


class ConversationSerializer(_Strict):
    before = serializers.UUIDField(required=False)


class SceneSerializer(_Strict):
    question = _Question(required=False)

"""Request validation (schemas AskWrite, Lab*Request, Rag*, AskSettingWrite; the
queries of the conversations)."""

from __future__ import annotations

import math
import unicodedata
from typing import Any

from rest_framework import serializers

MAX_QUESTION = 200
MAX_NAME = 30


class _Strict(serializers.Serializer[Any]):
    """additionalProperties: false"""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = {str(k): ["허용되지 않은 필드입니다."] for k in data if k not in self.fields}
            if unknown:
                raise serializers.ValidationError(unknown)
        return super().to_internal_value(data)


class _Text(serializers.CharField):
    def to_internal_value(self, data: Any) -> str:
        text = super().to_internal_value(data)
        try:
            text.encode()
        except UnicodeEncodeError as exc:  # one half of a surrogate pair
            raise serializers.ValidationError("읽을 수 없는 글자가 있습니다.") from exc
        return text


class _Question(_Text):
    def __init__(self, **kwargs: Any) -> None:
        super().__init__(max_length=MAX_QUESTION, trim_whitespace=True, **kwargs)


# Letters without a shape, and marks that only choose between two pictures of the same sign.
_FILLERS = frozenset("\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0")


def _is_seen(letter: str) -> bool:
    return unicodedata.category(letter) not in ("Cc", "Cf") and letter not in _FILLERS


class _Name(_Text):
    """One line without letters that nobody sees."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(max_length=MAX_NAME, trim_whitespace=True, **kwargs)

    def to_internal_value(self, data: Any) -> str:
        text = super().to_internal_value(data)
        seen = "".join(c for c in text if c.isspace() or _is_seen(c))
        # After that: a letter may have been cut in two by one of them.
        name = " ".join(unicodedata.normalize("NFC", seen).split())
        if not name:
            self.fail("blank")
        return name


class _YesOrNo(serializers.BooleanField):
    """Not "no" or 1, which Django would understand."""

    def to_internal_value(self, data: Any) -> bool:
        if not isinstance(data, bool):
            self.fail("invalid", input=data)
        return data


class AskSerializer(_Strict):
    question = _Question()
    instead_of = serializers.UUIDField(required=False)
    conversation_id = serializers.UUIDField(required=False)


class ConversationListSerializer(_Strict):
    limit = serializers.IntegerField(min_value=1, max_value=100, default=20)
    cursor = serializers.CharField(max_length=500, required=False)


class ConversationSerializer(_Strict):
    before = serializers.UUIDField(required=False)


# -- the settings of the lab (schema LabRecipe) --


class _Whole(serializers.IntegerField):
    def to_internal_value(self, data: Any) -> int:
        if isinstance(data, bool) or not isinstance(data, int):
            self.fail("invalid")
        return super().to_internal_value(data)


class _Number(serializers.FloatField):
    def to_internal_value(self, data: Any) -> float:
        if isinstance(data, bool) or not isinstance(data, int | float):
            self.fail("invalid")
        try:
            number = float(data)
        except OverflowError:  # an integer with hundreds of digits
            self.fail("invalid")
        if not math.isfinite(number):
            self.fail("invalid")
        return number


class _Cut(_Strict):
    where = serializers.ChoiceField(choices=["sentence", "heading", "fixed"])
    longest = _Whole(min_value=100, max_value=1000)
    overlap = _Whole(min_value=0, max_value=3)


class _Words(_Strict):
    repeat = _Number(min_value=0, max_value=3)
    length = _Number(min_value=0, max_value=1)


class _Meaning(_Strict):
    share = _Whole(min_value=0, max_value=100)
    numbers = _Whole(min_value=4, max_value=64)


class _Pick(_Strict):
    candidates = _Whole(min_value=10, max_value=50)
    variety = _Whole(min_value=0, max_value=90)
    pieces = _Whole(min_value=1, max_value=8)


class _Reads(_Whole):
    def to_internal_value(self, data: Any) -> int:
        value = super().to_internal_value(data)
        if value not in (4096, 8192, 16384):
            self.fail("invalid")
        return value


class _Answer(_Strict):
    freedom = _Number(min_value=0, max_value=1.5)
    reads = _Reads()


class RecipeSerializer(_Strict):
    cut = _Cut()
    words = _Words()
    meaning = _Meaning()
    pick = _Pick()
    answer = _Answer()


class LabTrySerializer(_Strict):
    question = _Question(required=False)
    recipe = RecipeSerializer()
    meaning = _YesOrNo(default=False)


class LabExamSerializer(_Strict):
    recipes = serializers.ListField(child=RecipeSerializer(), min_length=1, max_length=12)


class LabAnswerSerializer(_Strict):
    question = _Question()
    recipe = RecipeSerializer()


# -- the RAGs that are kept --


class RagSerializer(_Strict):
    name = _Name()
    recipe = RecipeSerializer()
    turn_on = _YesOrNo()


class RagPatchSerializer(_Strict):
    name = _Name(required=False)
    turn_on = _YesOrNo(required=False)

    def validate_turn_on(self, value: bool) -> bool:
        if not value:
            raise serializers.ValidationError("켤 때만 보냅니다. 끄기는 설정에서 합니다.")
        return value

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not attrs:
            raise serializers.ValidationError("바꿀 것이 없습니다.")
        return attrs


class SettingSerializer(_Strict):
    with_posts = _YesOrNo()
    chosen = serializers.UUIDField(allow_null=True)

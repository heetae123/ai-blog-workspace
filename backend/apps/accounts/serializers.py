"""Strict request serializers (unknown fields are 422, types are not coerced)."""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

from apps.accounts.models import UserPreferences
from apps.accounts.providers import valid_return_to


class StrictCharField(serializers.CharField):
    def to_internal_value(self, data: Any) -> str:
        if not isinstance(data, str):
            self.fail("invalid")
        return super().to_internal_value(data)


class StrictFloatField(serializers.FloatField):
    def to_internal_value(self, data: Any) -> float:
        if isinstance(data, bool) or not isinstance(data, int | float):
            self.fail("invalid")
        return super().to_internal_value(data)


class StrictBooleanField(serializers.BooleanField):
    def to_internal_value(self, data: Any) -> bool:
        if not isinstance(data, bool):
            self.fail("invalid")
        return bool(data)


class StrictSerializer(serializers.Serializer[Any]):
    """Rejects non-objects and unknown keys, as the contract schemas do (additionalProperties)."""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError(
                    {key: ["허용되지 않은 필드입니다."] for key in unknown}
                )
        return super().to_internal_value(data)


class LoginSerializer(StrictSerializer):
    email = serializers.EmailField(max_length=254)
    password = StrictCharField(min_length=1, max_length=128, trim_whitespace=False)


class PasswordChangeSerializer(StrictSerializer):
    # Length and strength of new_password are policy (A10_PASSWORD_POLICY), checked in the view.
    current_password = StrictCharField(min_length=1, max_length=128, trim_whitespace=False)
    new_password = StrictCharField(max_length=4096, trim_whitespace=False, allow_blank=True)


class PreferencesPatchSerializer(StrictSerializer):
    theme = serializers.ChoiceField(choices=UserPreferences.Theme.values, required=False)
    language = serializers.ChoiceField(choices=UserPreferences.Language.values, required=False)
    font_scale = StrictFloatField(min_value=0.8, max_value=1.5, required=False)
    notifications = StrictBooleanField(required=False)


class ConnectionStartSerializer(StrictSerializer):
    current_password = StrictCharField(
        min_length=1, max_length=128, trim_whitespace=False, required=False
    )
    return_to = StrictCharField(max_length=512, required=False)

    def validate_return_to(self, value: str) -> str:
        if not valid_return_to(value):
            raise serializers.ValidationError("같은 사이트의 화면 경로만 사용할 수 있습니다.")
        return value

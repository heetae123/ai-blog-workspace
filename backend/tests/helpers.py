import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "docs" / "contracts" / "schemas"


def validator(name: str) -> Draft202012Validator:
    schema = json.loads((SCHEMA_DIR / name).read_text(encoding="utf-8"))
    return Draft202012Validator(schema, format_checker=FormatChecker())


def assert_error_body(response: Any, code: str, status: int) -> dict[str, Any]:
    assert response.status_code == status
    body = json.loads(response.content)
    validator("Error.json").validate(body)
    assert body["code"] == code
    assert body["trace_id"] == response["X-Trace-Id"]
    return body

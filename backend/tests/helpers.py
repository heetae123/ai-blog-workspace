"""Shared test helpers: validate bodies against docs/contracts/schemas (with cross-schema $ref)."""

import json
from functools import cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "docs" / "contracts" / "schemas"


@cache
def _registry() -> Registry[Any]:
    resources = []
    for path in sorted(SCHEMA_DIR.glob("*.json")):
        schema = json.loads(path.read_text(encoding="utf-8"))
        resources.append((schema["$id"], Resource.from_contents(schema)))
    return Registry().with_resources(resources)


@cache
def validator(name: str) -> Draft202012Validator:
    """Validator for one schema file, e.g. validator("Job.json"); $ref to other files resolve."""
    schema = json.loads((SCHEMA_DIR / name).read_text(encoding="utf-8"))
    return Draft202012Validator(schema, registry=_registry(), format_checker=FormatChecker())


def assert_matches(response: Any, schema: str, status: int = 200) -> Any:
    """Assert status and that the JSON body matches the contract schema; return the body."""
    assert response.status_code == status, response.content[:500]
    body = json.loads(response.content)
    validator(schema).validate(body)
    return body


def assert_error_body(response: Any, code: str, status: int) -> dict[str, Any]:
    assert response.status_code == status, response.content[:500]
    body = json.loads(response.content)
    validator("Error.json").validate(body)
    assert body["code"] == code
    assert body["trace_id"] == response["X-Trace-Id"]
    return body

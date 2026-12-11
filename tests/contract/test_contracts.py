"""Static checks for docs/contracts (A00 owns the contract tooling).

These check the documents themselves. Runtime responses are checked by the
backend tests against the same JSON Schemas.
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator
from openapi_spec_validator import validate
from openapi_spec_validator.readers import read_from_filename

CONTRACTS = Path(__file__).resolve().parents[2] / "docs" / "contracts"
SCHEMAS = CONTRACTS / "schemas"
OPENAPI = CONTRACTS / "openapi.yaml"
ID_BASE = "https://ai-blog-workspace.invalid/contracts/v1/"


def _schemas() -> dict[str, dict[str, Any]]:
    return {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in sorted(SCHEMAS.glob("*.json"))}


def _openapi() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI.read_text(encoding="utf-8"))


def test_openapi_is_valid_3_1() -> None:
    spec, base_uri = read_from_filename(str(OPENAPI))
    validate(spec, base_uri=base_uri)


def test_operation_ids_are_unique_and_prefixed() -> None:
    ids = [
        op["operationId"]
        for item in _openapi()["paths"].values()
        for method, op in item.items()
        if method in {"get", "post", "put", "patch", "delete"}
    ]
    assert len(ids) == len(set(ids))
    assert all(re.match(r"^A\d\d_", i) for i in ids)


@pytest.mark.parametrize("name", sorted(_schemas()))
def test_schema_meta_and_id(name: str) -> None:
    schema = _schemas()[name]
    Draft202012Validator.check_schema(schema)
    assert schema["$id"] == f"{ID_BASE}{name}.json"
    assert schema["title"] == name


def test_components_match_schema_files() -> None:
    components = _openapi()["components"]["schemas"]
    refs = {k: v["$ref"] for k, v in components.items()}
    assert set(refs) == set(_schemas())
    assert all(v == f"./schemas/{k}.json" for k, v in refs.items())


def test_inter_schema_refs_resolve() -> None:
    names = set(_schemas())
    for name, schema in _schemas().items():
        for ref in re.findall(r'"\$ref":\s*"([^"]+)"', json.dumps(schema)):
            if ref.startswith("#"):
                continue
            target = ref.split("#")[0].rsplit("/", 1)[-1].removesuffix(".json")
            assert target in names, f"{name} -> {ref}"


def test_path_refs_point_to_components() -> None:
    text = OPENAPI.read_text(encoding="utf-8")
    components = set(_openapi()["components"]["schemas"])
    for ref in re.findall(r"#/components/schemas/(\w+)", text):
        assert ref in components, ref


def test_error_codes_table_matches_backend_registry() -> None:
    """MODULE_CONTRACTS section 6 is the SSOT for common error codes."""
    doc = (CONTRACTS / "MODULE_CONTRACTS.md").read_text(encoding="utf-8")
    section = doc.split("## 6.", 1)[1].split("## 7.", 1)[0]
    rows = re.findall(r"^\| `([A-Z_]+)` \| (\d{3}) \| (true|false) \|", section, re.M)
    documented = {(code, int(status), retryable == "true") for code, status, retryable in rows}
    assert len(documented) >= 14
    errors_py = Path(__file__).resolve().parents[2] / "backend" / "shared" / "errors.py"
    assert errors_py.exists(), "backend/shared/errors.py is the runtime registry"
    assert _backend_error_codes(errors_py) == documented


def _backend_error_codes(path: Path) -> set[tuple[str, int, bool]]:
    """Read `class ErrorCode(enum.Enum)` members `NAME = (status, retryable, message)` via AST."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "ErrorCode")
    codes: set[tuple[str, int, bool]] = set()
    for node in cls.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Tuple):
            name = node.targets[0].id  # type: ignore[attr-defined]
            status, retryable = (ast.literal_eval(e) for e in node.value.elts[:2])
            codes.add((name, status, retryable))
    return codes

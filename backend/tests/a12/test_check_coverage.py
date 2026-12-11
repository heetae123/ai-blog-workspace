"""A12-R06: the coverage judgement (MODULE_CONTRACTS 21.9) on synthetic coverage files."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "check_coverage.py"
spec = importlib.util.spec_from_file_location("check_coverage", SCRIPT)
assert spec and spec.loader
check_coverage = importlib.util.module_from_spec(spec)
sys.modules["check_coverage"] = check_coverage
spec.loader.exec_module(check_coverage)


def backend_json(path: Path, files: dict[str, tuple[int, int]]) -> Path:
    body = {
        "files": {
            name: {"summary": {"covered_lines": covered, "num_statements": total}}
            for name, (covered, total) in files.items()
        }
    }
    path.write_text(json.dumps(body), encoding="utf-8")
    return path


def test_groups_exclusions_and_thresholds(tmp_path: Path) -> None:
    source = backend_json(
        tmp_path / "c.json",
        {
            "apps/accounts/views.py": (95, 100),  # 90% group
            "apps/assets/service.py": (85, 100),  # 80% group
            "apps/assets/migrations/0001_initial.py": (0, 500),  # excluded
            "tests/a12/test_x.py": (0, 500),  # excluded
            "manage.py": (0, 10),  # excluded
        },
    )
    report = check_coverage.evaluate(check_coverage.load_backend(source))
    assert report["strict"] == 95.0 and report["general"] == 85.0 and report["failures"] == []
    assert set(report["apps"]) == {"backend:accounts", "backend:assets"}


def test_each_group_and_each_app_is_judged_separately(tmp_path: Path) -> None:
    source = backend_json(
        tmp_path / "c.json",
        {
            "apps/posts/core.py": (89, 100),  # strict group below 90
            "apps/graph/a.py": (60, 100),  # app below 70 and general below 80
            "apps/assets/b.py": (100, 200),
        },
    )
    report = check_coverage.evaluate(check_coverage.load_backend(source))
    text = " ".join(report["failures"])
    assert "90% group" in text and "80% group" in text and "backend:graph at 60.0%" in text


def test_main_reports_without_failing_unless_enforced(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = backend_json(tmp_path / "c.json", {"apps/jobs/x.py": (10, 100)})
    assert check_coverage.main(["--backend", str(source)]) == 0
    assert "coverage below target" in capsys.readouterr().err
    assert check_coverage.main(["--backend", str(source), "--enforce"]) == 1


def test_frontend_summary_and_absolute_paths(tmp_path: Path) -> None:
    summary = {
        "total": {"lines": {"total": 1, "covered": 1}},
        "C:\\repo\\frontend\\src\\modules\\a02\\autosave.ts": {
            "lines": {"total": 10, "covered": 9}
        },
        "C:\\repo\\frontend\\src\\modules\\a02\\view.test.tsx": {
            "lines": {"total": 10, "covered": 0}
        },
        "C:\\repo\\frontend\\src\\modules\\a09\\panel.tsx": {"lines": {"total": 10, "covered": 9}},
    }
    path = tmp_path / "coverage-summary.json"
    path.write_text(json.dumps(summary), encoding="utf-8")
    report = check_coverage.evaluate(check_coverage.load_frontend(path))
    assert report["strict"] == 90.0 and report["general"] == 90.0
    assert set(report["apps"]) == {"frontend:a02", "frontend:a09"}

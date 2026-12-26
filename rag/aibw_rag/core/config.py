"""Experiment files (TOML) and small helpers stages use to validate their own settings.

An experiment file fixes every setting of the eight stages. Example::

    name = "bm25-heading"            # must equal the file name without ".toml"
    description = "BM25 over heading-aware chunks"

    [corpus]
    dir = "../corpus"                # relative to this file
    include = ["**/*.md"]
    exclude = []

    [eval]
    path = "../eval/qa.jsonl"        # needed for retrieve and later stages

    [parse]
    [chunk]
    strategy = "heading"

    [[retriever]]                    # one or more; several are fused in [retrieve]
    name = "bm25"
    weight = 1.0
    [retriever.embed]
    kind = "bm25"
    [retriever.index]
    kind = "auto"

    [retrieve]
    top_k = 20
    [rerank]
    kind = "none"
    [generate]
    kind = "extractive"
    [evaluate]
    ks = [1, 3, 5, 10]

Stage tables are validated by the stage that owns them (``normalize_config`` in each stage
module); this module validates the frame around them.
"""

from __future__ import annotations

import re
import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import ConfigError

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_TOP_KEYS = {
    "name",
    "description",
    "corpus",
    "eval",
    "parse",
    "chunk",
    "retriever",
    "retrieve",
    "rerank",
    "generate",
    "evaluate",
}


@dataclass(frozen=True)
class RetrieverConfig:
    name: str
    weight: float
    embed: dict[str, Any]
    index: dict[str, Any]


@dataclass(frozen=True)
class ExperimentConfig:
    name: str
    description: str
    path: Path
    corpus_dir: Path
    include: tuple[str, ...]
    exclude: tuple[str, ...]
    eval_path: Path | None
    parse: dict[str, Any]
    chunk: dict[str, Any]
    retrievers: tuple[RetrieverConfig, ...]
    retrieve: dict[str, Any]
    rerank: dict[str, Any]
    generate: dict[str, Any]
    evaluate: dict[str, Any]


def load_experiment(path: Path) -> ExperimentConfig:
    path = path.resolve()
    if not path.is_file():
        raise ConfigError(f"experiment file not found: {path}")
    try:
        raw = tomllib.loads(path.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
        raise ConfigError(f"{path.name}: not valid TOML ({exc})") from exc
    where = path.name
    check_keys(raw, _TOP_KEYS, where)

    name = raw.get("name")
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise ConfigError(
            f"{where}: 'name' must be lower-case letters, digits, '-' or '_' (max 64 characters)"
        )
    if name != path.stem:
        raise ConfigError(f"{where}: 'name' is {name!r} but the file is named {path.stem!r}")
    description = req_type(raw.get("description", ""), str, f"{where}: description")

    corpus = table(raw, "corpus", where, required=True)
    check_keys(corpus, {"dir", "include", "exclude"}, f"{where}: [corpus]")
    corpus_rel = corpus.get("dir")
    if not isinstance(corpus_rel, str) or not corpus_rel:
        raise ConfigError(f"{where}: [corpus] dir is required")
    corpus_dir = (path.parent / corpus_rel).resolve()
    if not corpus_dir.is_dir():
        raise ConfigError(f"{where}: corpus folder not found: {corpus_dir}")
    include = opt_str_list(corpus, "include", ["**/*"], f"{where}: [corpus]")
    exclude = opt_str_list(corpus, "exclude", [], f"{where}: [corpus]")
    if not include:
        raise ConfigError(f"{where}: [corpus] include must not be empty")

    eval_table = table(raw, "eval", where)
    check_keys(eval_table, {"path"}, f"{where}: [eval]")
    eval_path: Path | None = None
    if "path" in eval_table:
        eval_rel = req_type(eval_table["path"], str, f"{where}: [eval] path")
        eval_path = (path.parent / eval_rel).resolve()
        if not eval_path.is_file():
            raise ConfigError(f"{where}: evaluation file not found: {eval_path}")

    raw_retrievers = raw.get("retriever")
    if not isinstance(raw_retrievers, list) or not raw_retrievers:
        raise ConfigError(f"{where}: at least one [[retriever]] is required")
    retrievers: list[RetrieverConfig] = []
    for i, r in enumerate(raw_retrievers, start=1):
        rwhere = f"{where}: [[retriever]] #{i}"
        if not isinstance(r, dict):
            raise ConfigError(f"{rwhere}: must be a table")
        check_keys(r, {"name", "weight", "embed", "index"}, rwhere)
        rname = r.get("name")
        if not isinstance(rname, str) or not NAME_RE.match(rname):
            raise ConfigError(f"{rwhere}: 'name' must be lower-case letters, digits, '-' or '_'")
        if any(rname == other.name for other in retrievers):
            raise ConfigError(f"{rwhere}: duplicate retriever name {rname!r}")
        weight = opt_float(r, "weight", 1.0, rwhere, minimum=0.0)
        if weight <= 0:
            raise ConfigError(f"{rwhere}: weight must be greater than 0")
        retrievers.append(
            RetrieverConfig(rname, weight, table(r, "embed", rwhere), table(r, "index", rwhere))
        )

    return ExperimentConfig(
        name=name,
        description=description,
        path=path,
        corpus_dir=corpus_dir,
        include=tuple(include),
        exclude=tuple(exclude),
        eval_path=eval_path,
        parse=table(raw, "parse", where),
        chunk=table(raw, "chunk", where),
        retrievers=tuple(retrievers),
        retrieve=table(raw, "retrieve", where),
        rerank=table(raw, "rerank", where),
        generate=table(raw, "generate", where),
        evaluate=table(raw, "evaluate", where),
    )


# -- helpers for stage settings ------------------------------------------------------------------
#
# Each stage's ``normalize_config(raw)`` returns a complete dict (defaults filled in, types fixed)
# so that two files that mean the same thing produce the same cache key, and rejects unknown
# settings so a typo cannot silently fall back to a default.


def check_keys(raw: Mapping[str, Any], allowed: set[str] | Sequence[str], where: str) -> None:
    unknown = set(raw) - set(allowed)
    if unknown:
        raise ConfigError(f"{where}: unknown setting(s) {sorted(unknown)}")


def table(
    raw: Mapping[str, Any], key: str, where: str, *, required: bool = False
) -> dict[str, Any]:
    value = raw.get(key)
    if value is None:
        if required:
            raise ConfigError(f"{where}: [{key}] is required")
        return {}
    if not isinstance(value, dict):
        raise ConfigError(f"{where}: [{key}] must be a table")
    return dict(value)


def req_type(value: Any, kind: type, where: str) -> Any:
    if isinstance(value, bool) and kind is not bool or not isinstance(value, kind):
        raise ConfigError(f"{where} must be {kind.__name__}")
    return value


def opt_int(
    raw: Mapping[str, Any],
    key: str,
    default: int,
    where: str,
    *,
    minimum: int | None = None,
    maximum: int | None = None,
) -> int:
    value = raw.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(f"{where}: {key} must be an integer")
    if minimum is not None and value < minimum:
        raise ConfigError(f"{where}: {key} must be at least {minimum}")
    if maximum is not None and value > maximum:
        raise ConfigError(f"{where}: {key} must be at most {maximum}")
    return value


def opt_float(
    raw: Mapping[str, Any],
    key: str,
    default: float,
    where: str,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
) -> float:
    value = raw.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ConfigError(f"{where}: {key} must be a number")
    value = float(value)
    if value != value or value in (float("inf"), float("-inf")):
        raise ConfigError(f"{where}: {key} must be a finite number")
    if minimum is not None and value < minimum:
        raise ConfigError(f"{where}: {key} must be at least {minimum}")
    if maximum is not None and value > maximum:
        raise ConfigError(f"{where}: {key} must be at most {maximum}")
    return value


def opt_bool(raw: Mapping[str, Any], key: str, default: bool, where: str) -> bool:
    value = raw.get(key, default)
    if not isinstance(value, bool):
        raise ConfigError(f"{where}: {key} must be true or false")
    return value


def opt_str(
    raw: Mapping[str, Any],
    key: str,
    default: str,
    where: str,
    *,
    choices: Sequence[str] | None = None,
) -> str:
    value = raw.get(key, default)
    if not isinstance(value, str):
        raise ConfigError(f"{where}: {key} must be text")
    if choices is not None and value not in choices:
        raise ConfigError(f"{where}: {key} must be one of {list(choices)}, got {value!r}")
    return value


def opt_str_list(raw: Mapping[str, Any], key: str, default: Sequence[str], where: str) -> list[str]:
    value = raw.get(key, list(default))
    if not isinstance(value, list) or not all(isinstance(v, str) and v for v in value):
        raise ConfigError(f"{where}: {key} must be a list of non-empty text values")
    return list(value)


def opt_int_list(
    raw: Mapping[str, Any], key: str, default: Sequence[int], where: str, *, minimum: int = 1
) -> list[int]:
    value = raw.get(key, list(default))
    ok = isinstance(value, list) and all(
        isinstance(v, int) and not isinstance(v, bool) and v >= minimum for v in value
    )
    if not ok or not value:
        raise ConfigError(f"{where}: {key} must be a non-empty list of integers >= {minimum}")
    return sorted(set(value))

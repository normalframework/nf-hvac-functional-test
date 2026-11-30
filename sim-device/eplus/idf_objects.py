"""Minimal IDF reader: objects as (type, [fields]) with comments stripped. Enough to find HVAC object keys."""

from __future__ import annotations

from pathlib import Path


def read_idf(path: Path) -> list[tuple[str, list[str]]]:
    return parse_idf(path.read_text(encoding="utf-8", errors="replace"))


def parse_idf(source: str) -> list[tuple[str, list[str]]]:
    text = "\n".join(line.split("!", 1)[0] for line in source.splitlines())
    out: list[tuple[str, list[str]]] = []
    for chunk in text.split(";"):
        parts = [p.strip() for p in chunk.split(",")]
        if not parts or not parts[0]:
            continue
        out.append((parts[0], parts[1:]))
    return out


def by_type(objs: list[tuple[str, list[str]]], kind: str) -> list[list[str]]:
    k = kind.lower()
    return [f for t, f in objs if t.lower() == k]


def num(v: str) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None

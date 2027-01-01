"""What one release did so far, on the disk of the operator, so that a new process can go back from the middle of it.

One file of lines: first what the release is about, then every step before it is taken. Each line is on the disk before the step is.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

NAME = "operation.jsonl"
FORMAT = "edge-operation/v1"
ENDS = ("installed", "restored")


class Record:
    def __init__(self, folder: Path):
        self.file = Path(folder) / NAME
        self.rows = self._read()

    def _read(self) -> list[dict]:
        if not self.file.exists():
            return []
        rows = []
        raw = self.file.read_bytes().split(b"\n")
        for n, line in enumerate(raw):
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except ValueError:
                if n != len(raw) - 1:  # only the last line can be half: its step was not taken
                    raise SystemExit(f"REFUSED: {self.file} is damaged") from None
        if not rows or rows[0].get("format") != FORMAT:
            raise SystemExit(f"REFUSED: {self.file} is damaged")
        return rows

    head = property(lambda self: self.rows[0] if self.rows else None)
    ended = property(lambda self: self.rows[-1]["step"] if self.rows and self.rows[-1].get("step") in ENDS else None)

    def begin(self, **head) -> None:
        if self.rows:
            if not self.ended:
                raise SystemExit(f"REFUSED, nothing was sent: the release in {self.file} did not finish. Go back first")
            number = next(n for n in range(1, 10000) if not self.file.with_name(f"operation-{n:03}.jsonl").exists())
            os.rename(self.file, self.file.with_name(f"operation-{number:03}.jsonl"))
        self.rows = []
        self._add({"format": FORMAT, "at": time.time(), **head}, "xb")

    def step(self, step: str, **more) -> None:
        self._add({"step": step, "at": time.time(), **more}, "ab")

    def _add(self, row: dict, mode: str) -> None:
        half = mode == "ab" and not self.file.read_bytes().endswith(b"\n")
        with open(self.file, "r+b" if half else mode) as f:
            if half:  # the step of that line was not taken
                f.truncate(self.file.read_bytes().rfind(b"\n") + 1)
                f.seek(0, os.SEEK_END)
            f.write(json.dumps(row).encode() + b"\n")
            f.flush()
            os.fsync(f.fileno())
        self.rows.append(row)

    def since_begin(self) -> list[dict]:
        """The steps of the attempt that did not finish; none after a finished one."""
        return [] if self.ended else self.rows[1:]

    def stopped(self) -> bool:
        """A session was stopped and the app was not started again since. After a restart somebody can have begun another one."""
        out = False
        for row in self.since_begin():
            if row["step"] == "stopped":
                out = bool(row.get("ok"))
            elif row["step"] in ("restart", *ENDS):
                out = False
        return out

    def unsure(self) -> set[str]:
        """Files whose content nobody can know: each was being sent when an attempt broke off, and was not sent again since."""
        open_, now = set(), None
        for row in self.since_begin():
            if row["step"] == "attempt":
                now = None  # what it was sending stays open
                continue
            open_.discard(now)
            now = row.get("file") if row["step"] == "send" else None
            if now:
                open_.add(now)
        return open_

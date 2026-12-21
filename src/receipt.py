"""Durable, path-free receipt of one weekly refresh run (contract: docs/run_summary.md)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile


JOB = "dvf-weekly-sync"
COUNTERS = (
    "years_checked", "years_skipped", "years_published",
    "files_downloaded", "files_uploaded", "files_skipped",
    "rows_added", "rows_changed", "rows_removed", "geography_published", "years_withdrawn",
)
# The stage active when a run fails is its only published diagnostic: never raw exception text.
STAGES = ("startup", "discovery", "manifest", "disk", "download", "processing", "upload", "geography")


class RunReceipt:
    """Track counters and, when a path is given, persist each state atomically."""

    def __init__(self, path: Path | None = None):
        self.path = Path(path) if path else None
        self.counters = dict.fromkeys(COUNTERS, 0)
        self.started_at = datetime.now(timezone.utc)
        self.stage = "startup"

    def enter(self, stage: str) -> None:
        if stage not in STAGES:
            raise ValueError(f"Unknown run stage: {stage}")
        self.stage = stage

    def add(self, **values: int) -> None:
        for name, value in values.items():
            self.counters[name] += int(value)

    def start(self) -> None:
        self._write("running", None, None)

    def finish(self, *, interrupted: bool = False, failed: bool = False) -> dict:
        error = "interrupted" if interrupted else f"{self.stage}_failed" if failed else None
        status = "error" if error else "alert" if self.counters["rows_removed"] or self.counters["years_withdrawn"] else "ok"
        return self._write(status, error, datetime.now(timezone.utc))

    def _write(self, status: str, error: str | None, finished: datetime | None) -> dict:
        payload = {
            "schema_version": 1,
            "job": JOB,
            "status": status,
            "error_code": error,
            "started_at": self.started_at.isoformat(timespec="seconds"),
            "finished_at": finished.isoformat(timespec="seconds") if finished else None,
            "duration_seconds": max(0, round((finished - self.started_at).total_seconds())) if finished else None,
            "counters": dict(self.counters),
        }
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, name = tempfile.mkstemp(prefix=".receipt-", dir=self.path.parent)
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                    json.dump(payload, stream, indent=2)
                    stream.write("\n")
                    stream.flush()
                    os.fsync(stream.fileno())
                os.chmod(name, 0o644)  # Status only: the host health probe reads it as another user.
                os.replace(name, self.path)
            finally:
                Path(name).unlink(missing_ok=True)
        return payload

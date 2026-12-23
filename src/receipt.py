"""Durable, path-free receipt of one weekly refresh run (contract: docs/run_summary.md)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
import sys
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

# Run ledger for the daily digest (job report contract v2 of the parent workspace's dev_monitor).
LEDGER_JOB = "dvf-explorer-weekly-sync@dvf_explorer"
STEPS = ("collect", "store", "compare", "publish")  # what each yearly file goes through, in order
LOCATIONS = "locations"
UNIT_LABEL = "yearly files"
SOURCE_CHECK_HOURS = 180  # one weekly run plus a margin
STOPPED = {
    "collect": "The official yearly files could not be checked or downloaded.",
    "store": "A yearly file could not be stored as a checked copy.",
    "compare": "The changes of a yearly file could not be recorded.",
    "publish": "A yearly file could not be published.",
    LOCATIONS: "The parcel locations could not be published.",
}
# What failed, said by the stage the run was in; "processing" and "upload" depend on the step instead.
STAGE_STOPPED = {
    "startup": "The refresh could not start.",
    "discovery": "The official source could not be reached.",
    "manifest": "The list of what is already published could not be read.",
    "disk": "There is not enough free disk space to process a yearly file.",
    "download": "An official yearly file could not be downloaded.",
    "geography": "The parcel locations could not be prepared.",
}
CLOSING_STOPPED = "The refresh stopped while tidying up; what it published stays online."


class RunReceipt:
    """Track counters and, when a path is given, persist each state atomically."""

    def __init__(self, path: Path | None = None, ledger: Path | None = None):
        self.path = Path(path) if path else None
        self.ledger = Path(ledger) if ledger else None
        self.counters = dict.fromkeys(COUNTERS, 0)
        self.started_at = datetime.now(timezone.utc)
        self.stage = "startup"
        # Progress per step, counted in yearly files (None until the source has been listed).
        self.total: int | None = None
        self.done = dict.fromkeys(STEPS, 0)
        self.position = 0  # index in STEPS of the step the current yearly file is in
        self.source_date = ""
        self.in_locations = False  # the parcel-location step is the one in progress
        self.locations_ran = False
        self.closing = False
        self.locations_total: int | None = None
        self.locations_done = 0
        self._ledger_closed = False

    def expect(self, total: int, source_date: str = "") -> None:
        """Declare how many yearly files the source offers and the date of its newest one."""
        self.total, self.source_date = total, source_date

    def advance(self, step: str) -> None:
        """The current yearly file has completed every step before ``step``."""
        target = STEPS.index(step)
        for name in STEPS[self.position:target]:
            self.done[name] += 1
        self.position = max(self.position, target)

    def next_unit(self, *, published: bool = True) -> None:
        """Close the current yearly file; an unpublished one (rehearsal) does not complete the last step."""
        for name in STEPS[self.position:len(STEPS) if published else len(STEPS) - 1]:
            self.done[name] += 1
        self.position = 0

    def locations(self, total: int | None = None) -> None:
        """Enter the parcel-location step; ``total`` is the number of yearly files the source offers."""
        self.in_locations = self.locations_ran = True
        if total is not None:
            self.locations_total = total

    def location_done(self) -> None:
        self.locations_done += 1

    def wrap_up(self) -> None:
        """Every step has run: a failure from here on belongs to none of them."""
        self.in_locations, self.closing = False, True

    def enter(self, stage: str) -> None:
        if stage not in STAGES:
            raise ValueError(f"Unknown run stage: {stage}")
        self.stage = stage

    def add(self, **values: int) -> None:
        for name, value in values.items():
            self.counters[name] += int(value)

    def start(self) -> None:
        self._write("running", None, None)
        self._append({"event": "start", "ts_utc": self.started_at.isoformat(timespec="seconds"), "trigger": ""})

    def finish(self, *, interrupted: bool = False, failed: bool = False) -> dict:
        error = "interrupted" if interrupted else f"{self.stage}_failed" if failed else None
        status = "error" if error else "alert" if self.counters["rows_removed"] or self.counters["years_withdrawn"] else "ok"
        finished = datetime.now(timezone.utc)
        payload = self._write(status, error, finished)  # The receipt first: the ledger is only a report.
        if not self._ledger_closed:  # A termination signal finishes the run twice; the ledger keeps one end.
            self._ledger_closed = True
            try:
                steps = self.steps("interrupted" if interrupted else status)
                self._append({
                    "event": "end", "ts_utc": finished.isoformat(timespec="seconds"),
                    "exit_code": 1 if error else 0, "status": "interrupted" if interrupted else status,
                    "counters": dict(self.counters), "message": self._message(steps, interrupted, bool(error)),
                    "dig_here": "", "steps": steps,
                })
            except Exception as problem:  # Never let the report change the outcome of the run.
                print(f"Run ledger not written ({type(problem).__name__}).", file=sys.stderr)
        return payload

    def _stopped_sentence(self, step: str, status: str) -> str:
        if status != "error":
            return "Stopped before the end."
        return STAGE_STOPPED.get(self.stage) or STOPPED[step]

    @staticmethod
    def _units(total: int, complete: int, failed: bool) -> dict:
        """Counts that always add up: a failure with nothing left to do is not a failed yearly file."""
        complete = max(0, min(complete, total))
        lost = int(failed and complete < total)
        return {"label": UNIT_LABEL, "total": total, "complete": complete, "partial": 0, "failed": lost,
                "not_attempted": total - complete - lost}

    def steps(self, status: str) -> list[dict]:
        """One entry per declared step: its state and how many yearly files went through it."""
        stopped = status in ("error", "interrupted")
        failing = None if not stopped or self.closing else LOCATIONS if self.in_locations else STEPS[self.position]
        entries = []
        for index, name in enumerate(STEPS):
            entry: dict = {"id": name, "status": "ok"}
            blocked = failing in STEPS and index > STEPS.index(failing)
            if failing == name:
                entry.update(status=status, message=self._stopped_sentence(name, status))
            elif blocked:
                entry["status"] = "skipped"
            if self.total is not None:
                entry["units"] = self._units(self.total, self.done[name], failing == name)
                waiting = entry["units"]["not_attempted"]
                if blocked and waiting:
                    entry["units"]["reasons"] = {"upstream_missing": waiting}
                elif failing is None and waiting:  # Rehearsal: built, never uploaded.
                    entry.update(status="skipped", message="Rehearsal: nothing was published.")
            entries.append(entry)
        if not stopped:
            if self.counters["years_withdrawn"]:
                entries[0].update(status="alert", message="The official source returned to an older file; "
                                                           "the newer one stays published.")
            if self.counters["rows_removed"]:
                entries[2].update(status="alert", message="Sales disappeared from the official source; "
                                                           "they are kept in the history.")
            if entries[0]["status"] == "ok":
                updated = self.counters["years_published"]
                entries[0]["message"] = (
                    f"{updated} yearly file{'s' if updated > 1 else ''} updated and published." if updated
                    else "Nothing new at the source.")
        if self.total is not None and (as_of := self._source_date()):
            entries[0]["fresh"] = {"as_of": as_of, "target_hours": SOURCE_CHECK_HOURS}
            if self.done["publish"] >= self.total:
                # What is published is the newest the source offers (it publishes twice a year): never stale.
                entries[0]["fresh"]["quiet"] = True
        last: dict = {"id": LOCATIONS, "status": "ok" if self.locations_ran and failing is None else "skipped"}
        if failing == LOCATIONS:
            last.update(status=status, message=self._stopped_sentence(LOCATIONS, status))
        if self.locations_total is not None:
            last["units"] = self._units(self.locations_total, self.locations_done, failing == LOCATIONS)
        return [*entries, last]

    def _source_date(self) -> str | None:
        try:
            stamp = datetime.fromisoformat(self.source_date)
        except ValueError:
            return None
        return (stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)).isoformat(timespec="seconds")

    def _message(self, steps: list[dict], interrupted: bool, failed: bool = False) -> str:
        if interrupted:
            return "The weekly refresh was stopped before the end; the next run resumes where it stopped."
        for wanted in ("error", "alert"):
            for step in steps:
                if step["status"] == wanted:
                    return step["message"]
        if failed:
            return CLOSING_STOPPED
        if self.counters["years_published"]:
            return "New official sales data is published."
        return "The published sales data is up to date."

    def _append(self, record: dict) -> None:
        """Append one run-ledger line (counts and fixed sentences only, like the receipt).

        Best effort: a ledger that cannot be written is reported on stderr and never stops the refresh.
        """
        if not self.ledger:
            return
        try:
            run_id = f"{LEDGER_JOB}-{self.started_at.strftime('%Y%m%dT%H%M%S%fZ')}"
            line = json.dumps({"job_id": LEDGER_JOB, "run_id": run_id, **record}, separators=(",", ":")) + "\n"
            self.ledger.parent.mkdir(parents=True, exist_ok=True)
            descriptor = os.open(self.ledger, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
            try:
                os.fchmod(descriptor, 0o644)  # Read by the host health probe as another user.
                os.write(descriptor, line.encode("utf-8"))
            finally:
                os.close(descriptor)
        except Exception as problem:
            print(f"Run ledger not written ({type(problem).__name__}).", file=sys.stderr)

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

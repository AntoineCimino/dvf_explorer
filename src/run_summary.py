"""Build the dev_monitor run-summary annotations from the weekly run receipt.

Usage: python -m src.run_summary <receipt.json>
Contract: docs/run_summary.md. Never fails the workflow (always exits 0).
"""
import json
import sys
from pathlib import Path

from src.receipt import COUNTERS


def build_summary(receipt: dict | None) -> tuple[str, str | None]:
    """Return (notice key=value line, warning reason or None)."""
    receipt = receipt if isinstance(receipt, dict) else {}
    counters = receipt.get("counters") if isinstance(receipt.get("counters"), dict) else {}
    values = {key: counters.get(key, 0) for key in COUNTERS}
    notice = " ".join(
        [f"new_version={'yes' if values['years_published'] else 'no'}"]
        + [f"{key}={value}" for key, value in values.items()]
        + [f"duration_seconds={receipt.get('duration_seconds') or 0}"]
    )
    alert = None
    if receipt.get("status") not in ("ok", "alert"):
        alert = f"The sync did not complete ({receipt.get('error_code') or 'receipt missing or unfinished'})."
    elif values["years_withdrawn"]:
        alert = f"{values['years_withdrawn']} years: the official source returned to an older file than the one published."
    elif values["rows_removed"]:
        alert = f"{values['rows_removed']} rows removed from the official source between versions (kept in the history)."
    return notice, alert


def main(argv: list[str]) -> int:
    try:
        receipt = json.loads(Path(argv[0]).read_text(encoding="utf-8"))
    except (OSError, ValueError, IndexError):
        receipt = None
    notice, alert = build_summary(receipt)
    print(f"::notice title=run-summary::{notice}")
    if alert:
        print(f"::warning title=run-alert::{alert}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

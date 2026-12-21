"""Track byte-exact versions of downloaded or archived DVF text files."""

import csv
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import re
import tempfile


FIELDS = (
    "name",
    "millesime",
    "version",
    "sha256",
    "size",
    "fetched_at",
    "origin",
    "url",
    "last_modified",
)
FILENAME = re.compile(r"valeursfoncieres[-_](\d{4})(?:[-_]s\d+)?\.txt", re.IGNORECASE)
ORIGINS = {"kdrive", "datagouv"}


def millesime_from_name(name: str) -> int:
    """Extract the publication year from a DVF source filename."""
    match = FILENAME.fullmatch(name)
    if not match:
        raise ValueError(f"Unrecognized DVF filename: {name!r}")
    return int(match.group(1))


def fingerprint(path: Path) -> tuple[str, int]:
    """Hash original bytes without loading a full source file into memory."""
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def read_registry(path: Path) -> list[dict[str, str]]:
    """Read the public CSV registry, or return an empty registry if absent."""
    if not path.exists():
        return []
    with path.open("r", newline="", encoding="utf-8") as source:
        reader = csv.DictReader(source)
        if tuple(reader.fieldnames or ()) != FIELDS:
            raise ValueError(f"Unexpected source registry schema: {path}")
        rows = list(reader)
    if any(None in row or any(value is None for value in row.values()) for row in rows):
        raise ValueError(f"Malformed source registry row: {path}")
    return rows


def register_source(
    source_path: Path,
    registry_path: Path,
    *,
    origin: str,
    url: str = "",
    last_modified: str = "",
    fetched_at: datetime | None = None,
) -> dict[str, str] | None:
    """Append a new content version; return None when its bytes are known.

    Only a source basename is persisted. A private kDrive URL is never stored.
    """
    source_path = Path(source_path)
    registry_path = Path(registry_path)
    year = millesime_from_name(source_path.name)
    if origin not in ORIGINS:
        raise ValueError(f"Unknown source origin: {origin!r}")
    if origin == "kdrive" and url:
        raise ValueError("Private archive URLs must not be recorded")

    checksum, size = fingerprint(source_path)
    rows = read_registry(registry_path)
    if any(row["sha256"] == checksum for row in rows):
        return None

    versions = [int(row["version"]) for row in rows if int(row["millesime"]) == year]
    timestamp = fetched_at or datetime.now(timezone.utc)
    if timestamp.utcoffset() is None:
        raise ValueError("fetched_at must include a timezone")
    row = {
        "name": source_path.name,
        "millesime": str(year),
        "version": str(max(versions, default=0) + 1),
        "sha256": checksum,
        "size": str(size),
        "fetched_at": timestamp.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "origin": origin,
        "url": url,
        "last_modified": last_modified,
    }
    _write_registry(registry_path, [*rows, row])
    return row


def _write_registry(registry_path: Path, rows: list[dict[str, str]]) -> None:
    registry_path = Path(registry_path)
    registry_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", newline="", encoding="utf-8", dir=registry_path.parent, delete=False
        ) as temporary:
            temporary_path = Path(temporary.name)
            writer = csv.DictWriter(temporary, fieldnames=FIELDS, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        os.replace(temporary_path, registry_path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def refresh_source_metadata(registry_path: Path, checksum: str, *, url: str, last_modified: str) -> None:
    """Record that known bytes were republished, so the next run can skip their download."""
    rows = read_registry(registry_path)
    for row in rows:
        if row["sha256"] == checksum and row["origin"] == "datagouv":
            row.update(url=url, last_modified=last_modified)
    _write_registry(registry_path, rows)


def drop_unpublished_versions(registry_path: Path, manifest: dict) -> int:
    """Forget downloaded versions that never became public. Returns how many.

    A failed run registers a version before publishing it. Numbering must restart from the
    latest public version, or its history step would be lost and could not be restored.
    """
    rows = read_registry(registry_path)
    history = manifest.get("snapshot_history") or {}
    kept = [
        row for row in rows
        if row["origin"] != "datagouv" or any(
            (str(entry["version"]), entry.get("source_sha256")) == (row["version"], row["sha256"])
            for entry in history.get(row["millesime"], [])
        )
    ]
    if len(kept) != len(rows):
        _write_registry(registry_path, kept)
    return len(rows) - len(kept)


def merge_published_versions(registry_path: Path, manifest: dict) -> int:
    """Add versions the public manifest knows and the registry lost. Returns how many."""
    rows = read_registry(registry_path)
    known = {row["sha256"] for row in rows}
    added = []
    for year, entries in sorted((manifest.get("snapshot_history") or {}).items()):
        for entry in entries:
            checksum = entry.get("source_sha256")
            if not checksum or checksum in known:
                continue
            if any(row["millesime"] == str(year) and row["version"] == str(entry["version"]) for row in rows):
                raise ValueError(f"Registry and public manifest disagree on {year} version {entry['version']}")
            row = {
                "name": entry["source_name"], "millesime": str(year), "version": str(entry["version"]),
                "sha256": checksum, "origin": entry.get("source_origin", "datagouv"),
                **{key: str(entry.get(f"source_{key}", "")) for key in ("size", "fetched_at", "url", "last_modified")},
            }
            known.add(checksum)
            added.append(row)
    if added:
        _write_registry(registry_path, [*rows, *added])
    return len(added)

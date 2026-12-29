"""Lists of places and yearly figures over every published year, in files the page reads once.

The yearly files (``search/<year>.json.gz``, ``kpis/<year>.json.gz``) stay the source: these files are
rebuilt from them each time a year is published.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
import gzip
import json
from pathlib import Path
import re

from src.exports import _write_json_gz

PLACES = "search/places.json.gz"
DEPARTMENT = re.compile(r"[0-9A-Z]{2,3}")


def is_yearly(relative: str) -> bool:
    return re.fullmatch(r"(kpis|search)/\d{4}\.json\.gz", relative) is not None


def _read(path: Path) -> dict:
    return json.loads(gzip.decompress(Path(path).read_bytes()))


def collect_places(years: Iterable[list[dict]]) -> list[dict]:
    """Merge yearly lists, the oldest first, into communes with their cadastral sections by postcode.

    A commune is given once, under its most recent name and postcode, and a section under its last
    postcode. A commune never published with a name cannot be searched and is left out.
    """
    communes: dict[str, dict] = {}
    sections: dict[str, dict[str, str]] = {}
    for places in years:
        named: dict[str, dict] = {}
        for place in places:
            insee, postcode = place["insee_code"], place.get("code_postal") or ""
            if place["kind"] == "section":
                known = sections.setdefault(insee, {})
                known[place["section"]] = postcode or known.get(place["section"], "")
            elif place.get("label"):
                # Listed twice in one year when its rows differ: the entry with a postcode wins.
                if insee not in named or (postcode and not named[insee]["code_postal"]):
                    named[insee] = {"insee_code": insee, "label": place["label"], "department": place["department"],
                                    "code_postal": postcode}
        for insee, entry in named.items():
            entry["code_postal"] = entry["code_postal"] or communes.get(insee, {}).get("code_postal", "")
            communes[insee] = entry
    for insee, entry in communes.items():
        by_postcode: dict[str, list[str]] = {}
        for section, postcode in sorted(sections.get(insee, {}).items()):
            by_postcode.setdefault(postcode, []).append(section)
        entry["sections"] = by_postcode
    return sorted(communes.values(), key=lambda entry: (entry["label"], entry["insee_code"]))


def write_place_files(manifest: dict, exports_root: Path, fetch: Callable[[str], Path]) -> list[str]:
    """Write the files that cover every year, name them in ``manifest`` and return their paths.

    ``fetch`` gives a local copy of a yearly file.
    """
    exports_root = Path(exports_root)
    searches = [path for _, path in sorted(manifest["search_files"].items())]
    _write_json_gz(exports_root / PLACES, {"communes": collect_places(_read(fetch(path))["places"] for path in searches)})
    manifest["places"], paths = PLACES, [PLACES]

    national: list[dict] = []
    rows: dict[str, list[tuple[str, int, str]]] = {}  # Kept as text: 450,000 dictionaries would not fit the job's memory.
    for _, path in sorted(manifest["kpi_files"].items()):
        figures = _read(fetch(path))
        national += figures["national"]
        for row in figures["communes"]:
            rows.setdefault(row["department"], []).append(
                (row["insee_code"], row["year"], json.dumps(row, ensure_ascii=False, separators=(",", ":"))))
    manifest["trends"] = {}
    for department, entries in sorted(rows.items()):
        if not DEPARTMENT.fullmatch(department):
            continue
        relative = f"kpis/departments/{department}.json.gz"
        _write_json_gz(exports_root / relative, {
            "national": national, "communes": [json.loads(text) for _, _, text in sorted(entries)],
        })
        manifest["trends"][department] = relative
        paths.append(relative)
    return paths

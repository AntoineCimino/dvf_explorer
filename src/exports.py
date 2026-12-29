"""Build small year-scoped indexes and department Parquet files for the fronts."""

from __future__ import annotations

from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from typing import Any

import duckdb

from src.parse import CANONICAL_COLUMNS


SOURCE_URL = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres"
LICENSE = "Licence Ouverte 2.0"
CONTRACT_VERSION = "1.0"


def _write_json_gz(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as compressed:
            compressed.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    temporary.replace(path)


def _write_immutable_index(exports_root: Path, directory: str, payload: dict[str, str]) -> str:
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(encoded).hexdigest()[:16]
    relative = f"{directory}/index-{digest}.json"
    target = exports_root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_bytes(encoded)
    return relative


def publish_raw_source(source: Path, exports_root: Path, *, year: int, version: int) -> str:
    """Retain a downloadable, reproducibly gzipped copy of source TXT bytes."""
    source, exports_root = Path(source), Path(exports_root)
    relative = f"sources/{year}/version={version}/{source.name}.gz"
    target = exports_root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.name}.tmp")
    with source.open("rb") as original, temporary.open("wb") as raw:
        with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed:
            shutil.copyfileobj(original, compressed, length=1024 * 1024)
    temporary.replace(target)
    manifest_path = exports_root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    snapshot = manifest.setdefault("snapshots", {}).setdefault(str(year), {})
    snapshot.update({"version": version, "raw_source": relative})
    history = manifest.setdefault("snapshot_history", {}).setdefault(str(year), [])
    for entry in history:
        if int(entry.get("version", -1)) == version:
            entry["raw_source"] = relative
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return relative


def record_snapshot_source(exports_root: Path, row: dict[str, str]) -> None:
    """Store the registry row's public provenance so the registry can be rebuilt from the manifest."""
    manifest_path = Path(exports_root) / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    provenance = {f"source_{key}": row[key] for key in ("size", "fetched_at", "origin", "url", "last_modified")}
    for entry in [manifest["snapshots"][row["millesime"]], *manifest["snapshot_history"][row["millesime"]]]:
        if int(entry.get("version", -1)) == int(row["version"]):
            entry.update(provenance)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _fetch_all(connection: duckdb.DuckDBPyConnection, query: str, parameters: list | None = None) -> list[dict[str, Any]]:
    cursor = connection.execute(query, parameters or [])
    names = [item[0] for item in cursor.description]
    rows: list[dict[str, Any]] = []
    while batch := cursor.fetchmany(10_000):
        rows.extend(dict(zip(names, row)) for row in batch)
    return rows


def _json_value(value: Any) -> Any:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if hasattr(value, "as_tuple"):
        return float(value)
    return value


def _normalise_kpis(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{key: _json_value(value) for key, value in row.items()} for row in rows]


def _copy_parquet(connection: duckdb.DuckDBPyConnection, query: str, target: Path, parameters: list) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.name}.tmp")
    temporary.unlink(missing_ok=True)
    escaped = temporary.resolve().as_posix().replace("'", "''")
    connection.execute(
        f"COPY ({query}) TO '{escaped}' (FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 15, ROW_GROUP_SIZE 100000)",
        parameters,
    )
    temporary.replace(target)


# Rows of one parcel together: similar values follow each other, and the files are a quarter lighter.
_FIRST_IN_ORDER = ("insee_code", "prefixe_section", "section", "no_plan", "date_mutation", "nature_mutation", "valeur_fonciere")
_SALE_ORDER = ", ".join(f'"{column}"' for column in (
    *_FIRST_IN_ORDER, *(column for column in CANONICAL_COLUMNS if column not in _FIRST_IN_ORDER)))


def sale_file_query(rows: str) -> str:
    """The rows of a department file, as the page reads them, from ``rows``: a table with an optional filter."""
    projection = ", ".join(f'"{column}"' for column in CANONICAL_COLUMNS)
    return (
        f"SELECT {projection}, CAST(NULL AS VARCHAR) AS status, CAST(NULL AS VARCHAR) AS flag, "
        f"CAST(NULL AS DOUBLE) AS latitude, CAST(NULL AS DOUBLE) AS longitude FROM {rows} ORDER BY {_SALE_ORDER}"
    )


def rewrite_sale_file(source: Path, target: Path) -> bool:
    """Write a published department file in the current layout. False when it already is.

    The rows are compared one by one with those of the source before the file is kept.
    """
    connection = duckdb.connect()
    try:
        configure_connection(connection, Path(target).parent / "spill")
        columns = [row[0] for row in connection.execute("DESCRIBE SELECT * FROM read_parquet(?, hive_partitioning=false)", [str(source)]).fetchall()]
        if "mutation_key" not in columns:
            return False
        if missing := set(CANONICAL_COLUMNS) - set(columns):
            raise ValueError(f"{Path(source).name} lacks {sorted(missing)}")
        _copy_parquet(connection, sale_file_query("read_parquet(?, hive_partitioning=false)"), target, [str(source)])
        kept = "SELECT * EXCLUDE (mutation_key) FROM read_parquet(?, hive_partitioning=false)"
        written = "SELECT * FROM read_parquet(?, hive_partitioning=false)"
        for left, right, files in ((kept, written, [source, target]), (written, kept, [target, source])):
            if connection.execute(f"SELECT count(*) FROM (({left}) EXCEPT ALL ({right}))", [str(path) for path in files]).fetchone()[0]:
                Path(target).unlink()
                raise ValueError(f"{Path(source).name}: the rewritten rows differ from the published ones")
        return True
    finally:
        connection.close()


def configure_connection(connection: duckdb.DuckDBPyConnection, spill_dir: Path) -> None:
    """Keep DuckDB small on the VPS that also serves the site: one thread, bounded memory, disk spill."""
    connection.execute("SET threads=1")
    connection.execute("SET preserve_insertion_order=true")
    memory_limit = os.environ.get("DVF_DUCKDB_MEMORY_LIMIT")
    if memory_limit:
        if not re.fullmatch(r"\d+(?:\.\d+)?\s*(?:KB|MB|GB|TB)", memory_limit, re.I):
            raise ValueError("DVF_DUCKDB_MEMORY_LIMIT must be a size such as 3GB")
        connection.execute(f"SET memory_limit = '{memory_limit}'")
    escaped_spill = Path(spill_dir).as_posix().replace("'", "''")
    connection.execute(f"SET temp_directory = '{escaped_spill}'")


def write_indicators(connection: duckdb.DuckDBPyConnection, rows: str, exports_root: Path, *, year: int) -> str:
    """Write the indicators of one year from its source rows and return their relative path.

    DVF has no sale identifier, and its disposition number is nearly always 1. The sale rule is the
    one of the page (fronts/web/src/sales.ts): same date, nature, price and commune. Surfaces and
    prices per square metre only use sales with exactly one building, counted once per land use.
    """
    parcel = "prefixe_section, section, no_plan"
    building = (f"{parcel}, type_local, surface_reelle_bati, nombre_pieces_principales, no_voie, btq, voie, "
                "lot_1, lot_2, lot_3, lot_4, lot_5")
    connection.execute(f"""
        CREATE OR REPLACE TEMP TABLE sale_rows AS
        SELECT *, md5_number(concat_ws('|', CAST(date_mutation AS VARCHAR), coalesce(nature_mutation, ''),
                 coalesce(CAST(valeur_fonciere AS VARCHAR), ''), insee_code,
                 CASE WHEN valeur_fonciere IS NULL THEN concat_ws(' ', no_voie, voie, section, no_plan) ELSE '' END)) AS sale_id
        FROM (SELECT date_mutation, nature_mutation, valeur_fonciere, insee_code, code_departement, commune, code_postal,
                     {building}, nature_culture, nature_culture_speciale, surface_terrain FROM {rows})
        WHERE code_departement IS NOT NULL AND date_mutation IS NOT NULL AND insee_code IS NOT NULL
    """)
    connection.execute(f"""
        CREATE OR REPLACE TEMP TABLE sales AS
        WITH repeated AS (
            SELECT sale_id, {building}, count(*) AS copies FROM sale_rows
            WHERE coalesce(type_local, '') NOT IN ('', 'Dépendance')
            GROUP BY sale_id, {building}, nature_culture, nature_culture_speciale, surface_terrain
        ), properties AS (
            SELECT sale_id, surface_reelle_bati AS surface, max(copies) AS copies FROM repeated GROUP BY sale_id, {building}
        ), single AS (
            SELECT sale_id, nullif(sum(surface), 0) AS surface FROM properties GROUP BY sale_id HAVING sum(copies) = 1
        ), grouped AS (
            SELECT sale_id, min(insee_code) AS insee_code, min(code_departement) AS department, min(commune) AS commune,
                   min(code_postal) AS code_postal, max(valeur_fonciere) AS price
            FROM sale_rows GROUP BY sale_id
        )
        SELECT grouped.*, surface, nullif(price, 0) / surface AS price_per_m2 FROM grouped LEFT JOIN single USING (sale_id)
    """)
    measures = """count(*)::BIGINT AS transaction_count, count(price_per_m2)::BIGINT AS price_per_m2_count,
        median(price) AS median_price, median(price_per_m2) AS median_price_per_m2,
        quantile_cont(price_per_m2, 0.25) AS p25_price_per_m2, quantile_cont(price_per_m2, 0.75) AS p75_price_per_m2,
        median(surface) AS median_surface"""
    national = _fetch_all(connection, f"SELECT 'France' AS commune, 'FR' AS insee_code, '00' AS department, {measures} FROM sales")
    departments = _fetch_all(connection, f"""
        SELECT 'Département ' || department AS commune, department AS insee_code, department, {measures}
        FROM sales GROUP BY department ORDER BY department""")
    communes = _fetch_all(connection, f"""
        SELECT min(commune) AS commune, insee_code, min(code_postal) AS code_postal, min(department) AS department, {measures}
        FROM sales GROUP BY insee_code ORDER BY commune, insee_code""")
    connection.execute("DROP TABLE sales; DROP TABLE sale_rows")
    for row in (*national, *departments, *communes):
        row["year"] = year
    relative = f"kpis/{year}.json.gz"
    _write_json_gz(Path(exports_root) / relative, {
        "national": _normalise_kpis(national),
        "departments": _normalise_kpis(departments),
        "communes": _normalise_kpis(communes),
    })
    return relative


def generate_year_exports(
    parquet_root: Path,
    exports_root: Path,
    *,
    year: int,
    version: int,
    source_name: str,
    source_sha256: str,
) -> dict[str, Any]:
    """Create a year bundle and merge its paths into exports/manifest.json."""
    parquet_root, exports_root = Path(parquet_root), Path(exports_root)
    if not parquet_root.exists():
        raise FileNotFoundError("Parsed DVF snapshots are missing")
    root = parquet_root.resolve().as_posix().replace("'", "''")
    exports_root.mkdir(parents=True, exist_ok=True)
    temporary_name = tempfile.mkdtemp(prefix=f"dvf-export-{year}-", dir=exports_root)
    spill_dir = Path(temporary_name) / "spill"
    spill_dir.mkdir()
    connection = duckdb.connect(str(Path(temporary_name) / "exports.duckdb"))
    configure_connection(connection, spill_dir)
    connection.execute(f"""
        CREATE TEMP VIEW dvf_snapshots AS
        SELECT * FROM read_parquet(
          '{root}/millesime={year}/version={version}/dept=*/part-00000.parquet',
          hive_partitioning=true, union_by_name=true
        )
    """)

    missing_keys = connection.execute(
        "SELECT count(*) FROM dvf_snapshots WHERE CAST(millesime AS INTEGER)=? "
        "AND (date_mutation IS NULL OR insee_code IS NULL OR no_disposition IS NULL)",
        [year],
    ).fetchone()[0]
    if missing_keys:
        connection.close()
        shutil.rmtree(temporary_name, ignore_errors=True)
        raise ValueError(f"Cannot build mutation keys: {missing_keys} rows lack required fields")

    base_filter = "CAST(millesime AS INTEGER) = ? AND code_departement IS NOT NULL"
    result: dict[str, Any] = {"year": str(year), "details": {}, "files": []}
    try:
        depts = [row[0] for row in connection.execute(
            f"SELECT DISTINCT code_departement FROM dvf_snapshots WHERE {base_filter} ORDER BY 1",
            [year],
        ).fetchall()]
        for department in depts:
            safe_dept = "".join(char if char.isalnum() or char in "-_" else "_" for char in str(department))
            relative = f"details/{year}/version={version}/{safe_dept}.parquet"
            target = exports_root / relative
            query = sale_file_query(f"dvf_snapshots WHERE {base_filter} AND dept=? AND code_departement=?")
            _copy_parquet(connection, query, target, [year, department, department])
            result["details"][str(department)] = relative
            result["files"].append(relative)

        kpi_path = write_indicators(
            connection, "(SELECT * FROM dvf_snapshots "
            f"WHERE CAST(millesime AS INTEGER) = {int(year)})", exports_root, year=int(year),
        )
        result["kpis"] = kpi_path
        result["files"].append(kpi_path)

        places = _fetch_all(connection, """
            SELECT commune AS label, 'commune' AS kind, insee_code,
                   code_departement AS department, min(code_postal) AS code_postal,
                   NULL::VARCHAR AS section
            FROM dvf_snapshots
            WHERE CAST(millesime AS INTEGER)=? AND insee_code IS NOT NULL
            GROUP BY commune, insee_code, code_departement
            UNION ALL
            SELECT any_value(commune) || ' · section ' || coalesce(prefixe_section, '') || section AS label,
                   'section' AS kind, insee_code, code_departement AS department,
                   min(code_postal) AS code_postal, coalesce(prefixe_section, '') || section AS section
            FROM dvf_snapshots
            WHERE CAST(millesime AS INTEGER)=? AND insee_code IS NOT NULL AND section IS NOT NULL
            GROUP BY insee_code, code_departement, prefixe_section, section
            ORDER BY kind, label
        """, [year, year])
        search_path = f"search/{year}.json.gz"
        _write_json_gz(exports_root / search_path, {"places": places})
        result["search_index"] = search_path
        result["files"].append(search_path)

        manifest_path = exports_root / "manifest.json"
        manifest = {}
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest.setdefault("kpi_files", {})[str(year)] = kpi_path
        manifest.setdefault("search_files", {})[str(year)] = search_path
        manifest.setdefault("departments", {})
        for department, relative in result["details"].items():
            manifest["departments"].setdefault(department, {}).setdefault("details", {})[str(year)] = relative
        manifest.setdefault("snapshots", {})[str(year)] = {
            "version": version,
            "source_name": source_name,
            "source_sha256": source_sha256,
            "details": result["details"],
        }
        versions = manifest.setdefault("snapshot_history", {}).setdefault(str(year), [])
        snapshot_entry = {
            "version": version,
            "source_name": source_name,
            "source_sha256": source_sha256,
            "details": result["details"],
        }
        versions[:] = [entry for entry in versions if int(entry.get("version", -1)) != version]
        versions.append(snapshot_entry)
        versions.sort(key=lambda entry: int(entry["version"]))
        kpi_index = _write_immutable_index(exports_root, "kpis", manifest["kpi_files"])
        search_index = _write_immutable_index(exports_root, "search", manifest["search_files"])
        manifest.update({
            "contract_version": CONTRACT_VERSION,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "kpis": kpi_index,
            "search_index": search_index,
            "years": sorted(manifest["snapshots"], key=int),
            "source": {
                "name": "DGFiP — Demandes de valeurs foncières",
                "url": SOURCE_URL,
                "license": LICENSE,
            },
        })
        temporary = manifest_path.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(manifest_path)
        result["files"].extend([kpi_index, search_index, "manifest.json"])
        return result
    finally:
        connection.close()
        shutil.rmtree(temporary_name, ignore_errors=True)

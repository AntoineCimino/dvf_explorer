"""Command-line entry point for importing, reconciling, and publishing DVF data."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
from threading import Lock
import re
import shutil
import signal
import sys
import tempfile
import traceback

import duckdb

from src.data_host import (
    check_manifest_preserved,
    download_export,
    fetch_manifest,
    publish_file,
    read_manifest,
    restore_snapshot_year,
    upload_exports,
)
from src.audit import audit_snapshot, write_audit
from src.datagouv import DATASET_API, discover_publications, download_publication
from src.diff import compare_snapshot_files
from src.exports import configure_connection, generate_year_exports, publish_raw_source, record_snapshot_source, rewrite_sale_file, write_indicators
from src.geography import (
    GEOGRAPHY_DATASET_API,
    GEOGRAPHY_DATASET_URL,
    build_geography_lookup,
    discover_geography_publications,
    download_geography_publication,
)
from src.import_archive import collect_sources
from src import store
from src.places import is_yearly, write_place_files
from src.parse import create_view, parse_file
from src.receipt import RunReceipt
from src.sources import (
    drop_unpublished_versions,
    fingerprint,
    merge_published_versions,
    millesime_from_name,
    read_registry,
    refresh_source_metadata,
    register_source,
)


# Peak extra disk per downloaded byte, measured on 2022 and rounded up (docs/weekly_sync_vps.md).
TRANSACTION_WORKING_RATIO = 20
GEOGRAPHY_WORKING_RATIO = 4
DEFAULT_ARCHIVE_BYTES = 100 * 2**20


def ingest_file(
    source: Path,
    *,
    origin: str,
    registry_path: Path,
    parquet_root: Path,
    history_root: Path,
    url: str = "",
    last_modified: str = "",
    compare: bool = True,
    on_stored=None,
) -> tuple[bool, int, int]:
    """Register and parse one source. ``compare`` records the row changes since the previous version.

    ``on_stored`` is called once the parsed copy has passed its audit, before any comparison.
    """
    checksum, _ = fingerprint(source)
    registry = read_registry(registry_path)
    year = millesime_from_name(source.name)
    existing = next((row for row in registry if row["sha256"] == checksum), None)
    version = int(existing["version"]) if existing else max(
        (int(row["version"]) for row in registry if int(row["millesime"]) == year), default=0
    ) + 1
    snapshot_dir = parquet_root / f"millesime={year}" / f"version={version}"
    if existing and snapshot_dir.exists():
        _audit_ingested_snapshot(source, parquet_root, year, version, checksum)
        return False, version, 0
    compare = compare and version > 1
    if compare:
        previous_dir = parquet_root / f"millesime={year}" / f"version={version - 1}"
        if not previous_dir.exists():
            raise FileNotFoundError(
                f"Previous snapshot {year} version {version - 1} is unavailable; restore it before comparing"
            )

    outputs = parse_file(source, parquet_root, version=version)
    _audit_ingested_snapshot(source, parquet_root, year, version, checksum)
    if on_stored:
        on_stored()
    event_count = 0
    if compare:
        history_file = history_root / f"millesime={year}" / f"versions={version - 1}-{version}" / "row_history.parquet"
        counts = compare_snapshot_files(
            parquet_root / f"millesime={year}" / f"version={version - 1}",
            parquet_root / f"millesime={year}" / f"version={version}",
            history_file,
            previous_version=version - 1,
            current_version=version,
        )
        event_count = counts["added"] + counts["removed"] + counts["modified"]
        print(f"Comparison {year} v{version - 1}→v{version}: {counts}")
    if existing is None:
        register_source(
            source, registry_path, origin=origin, url=url, last_modified=last_modified,
        )
    print(f"Processed {year} version {version}; wrote {len(outputs)} department partitions.")
    return True, version, event_count


def _audit_ingested_snapshot(source: Path, parquet_root: Path, year: int, version: int, checksum: str) -> None:
    audit = audit_snapshot(
        source, parquet_root, year=year, version=version, registry_sha256=checksum,
    )
    print(write_audit(audit), end="")
    if audit["result"] != "pass":
        raise RuntimeError(f"Independent source-to-Parquet audit failed: {audit['failures']}")


def _command_ingest(args) -> int:
    changed, _, _ = ingest_file(
        args.source, origin=args.origin, registry_path=args.registry,
        parquet_root=args.parquet, history_root=args.history,
        url=args.url, last_modified=args.last_modified,
    )
    if not changed:
        print("Source bytes already registered and parsed; no work needed.")
    return 0


def _command_import_archive(args) -> int:
    if args.site_url and args.no_exports:
        raise ValueError("--site-url requires data exports")
    source, raw_dir = args.source.resolve(), args.raw_dir.resolve()
    if source == raw_dir or raw_dir in source.parents or source in raw_dir.parents:
        raise ValueError("The archive path and --raw-dir must not overlap: the originals would be moved or deleted")
    args.raw_dir.mkdir(parents=True, exist_ok=True)
    run, published = RunReceipt(), None
    if args.site_url:
        published = fetch_manifest(args.site_url, args.exports)
        if published:
            drop_unpublished_versions(args.registry, published)
            merge_published_versions(args.registry, published)
        elif read_registry(args.registry):
            raise RuntimeError("The registry lists versions but the public host has no manifest; restore it first")
    changed_count = 0
    with tempfile.TemporaryDirectory(prefix="dvf-archive-", dir=args.raw_dir) as staging_name:
        sources = collect_sources(args.source, Path(staging_name))
        full_years = {millesime_from_name(path.name) for path in sources if not _is_half_year(path.name)}
        for staged in sources:
            checksum, _ = fingerprint(staged)
            year = millesime_from_name(staged.name)
            known = next((row for row in read_registry(args.registry) if row["sha256"] == checksum), None)
            if published and known and _is_settled(published, known):
                print(f"Already published: {staged.name}")
                staged.unlink()
                continue
            served = (published or {}).get("snapshots", {}).get(str(year), {})
            if _keeps_full_year(staged.name, served) or (_is_half_year(staged.name) and year in full_years):
                print(f"Kept the full year {year}: {staged.name} covers only one semester.")
                staged.unlink()
                continue
            if served and not _is_half_year(served.get("source_name") or ""):
                # An archive only fills a missing year or completes a half year; it never replaces a full one.
                print(f"Already served as a full year: {staged.name} skipped.")
                staged.unlink()
                continue
            # Past this point a served year is a half year, and this file covers the full year. Comparing
            # them would report every sale of the other semester as added: they were only not covered.
            completes_half_year = bool(served) and not _is_half_year(staged.name)
            if served and not completes_half_year and not (args.parquet / f"millesime={year}" / f"version={served['version']}").exists():
                restore_snapshot_year(args.site_url, published, args.parquet, args.exports,
                                      year=year, version=int(served["version"]))
            raw_target = args.raw_dir / staged.name
            staged.replace(raw_target)
            changed, version, _ = ingest_file(
                raw_target, origin="kdrive", registry_path=args.registry,
                parquet_root=args.parquet, history_root=args.history, compare=not completes_half_year,
            )
            if not changed and not published:
                continue
            changed_count += 1
            if args.no_exports:
                continue
            current = next(row for row in read_registry(args.registry) if row["sha256"] == checksum)
            result = generate_year_exports(
                args.parquet, args.exports, year=year, version=version,
                source_name=current["name"], source_sha256=checksum,
            )
            files = [*result["files"], publish_raw_source(raw_target, args.exports, year=year, version=version)]
            record_snapshot_source(args.exports, current)
            if version > 1:
                history = _add_history_export(args.history, args.exports, year, version - 1, version)
                files += [history] if history else []
            print(f"Exported {year} version {version}: {len(files)} files.")
            if args.site_url:
                published = _publish(args, run, published, files)
            _drop_raw(raw_target)
    if not changed_count:
        print("Archive already imported; no work needed.")
    return 0


def _command_rebuild_indicators(args) -> int:
    """Recompute the indicators of every published year from its published department files."""
    published = fetch_manifest(args.site_url, args.exports)
    if not published:
        raise RuntimeError("The data host has no manifest")
    manifest, paths = json.loads(json.dumps(published)), []
    manifest.setdefault("kpi_files", {})
    for year, snapshot in sorted(manifest["snapshots"].items()):
        if not snapshot.get("details"):
            raise RuntimeError(f"The manifest lists no department files for {year}")
        with tempfile.TemporaryDirectory(prefix="dvf-indicators-", dir=args.exports) as folder:
            for relative in snapshot["details"].values():
                download_export(args.site_url, relative, Path(folder) / Path(relative).name)
            connection = duckdb.connect()
            try:
                configure_connection(connection, Path(folder) / "spill")
                pattern = Path(folder).resolve().as_posix().replace("'", "''")
                manifest["kpi_files"][year] = write_indicators(
                    connection, f"read_parquet('{pattern}/*.parquet', union_by_name=true)", args.exports, year=int(year))
            finally:
                connection.close()
        paths.append(manifest["kpi_files"][year])
        print(f"Indicators rebuilt for {year}.")
    manifest["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    (args.exports / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    _publish(args, RunReceipt(), published, paths)
    return 0


def _command_rebuild_site_files(args) -> int:
    """Rewrite the published department files in the current layout, then the files that cover every year.

    Rows do not change, so versions do not either. A file already rewritten is skipped: a stopped run
    is simply started again.
    """
    published = fetch_manifest(args.site_url, args.exports)
    if not published:
        raise RuntimeError("The data host has no manifest")
    token = os.environ.get("DVF_UPLOAD_TOKEN", "")
    years = [str(args.year)] if args.year else sorted(published["snapshots"], reverse=True)
    before = after = 0
    one_at_a_time = Lock()
    for year in years:
        rewritten = 0
        with tempfile.TemporaryDirectory(prefix="dvf-export-rewrite-", dir=args.exports) as folder:
            def rewrite(relative: str) -> tuple[int, int] | None:
                work = Path(folder) / Path(relative).stem
                source, target = work / "published.parquet", work / "rewritten.parquet"
                try:
                    if store.is_store(args.site_url) and store.recover(args.site_url, relative, target):
                        # A stopped run left this one aside, already rewritten: a cut file cannot be read, and stops here.
                        duckdb.connect().execute("SELECT count(*) FROM read_parquet(?)", [str(target)]).fetchone()
                        print(f"{relative}: put back after an interrupted run.", flush=True)
                        if not args.no_publish:
                            publish_file(args.site_url, relative, target, token)
                        return target.stat().st_size, target.stat().st_size
                    download_export(args.site_url, relative, source)
                    with one_at_a_time:  # The transfers run together, not the queries: their memory would add up.
                        if not rewrite_sale_file(source, target):
                            return None
                    if not args.no_publish:
                        publish_file(args.site_url, relative, target, token)
                    return source.stat().st_size, target.stat().st_size
                finally:
                    shutil.rmtree(work, ignore_errors=True)

            with ThreadPoolExecutor(max_workers=args.workers) as pool:
                try:
                    for sizes in pool.map(rewrite, published["snapshots"][year]["details"].values()):
                        if sizes:
                            rewritten += 1
                            before, after = before + sizes[0], after + sizes[1]
                except BaseException:
                    pool.shutdown(cancel_futures=True)
                    raise
        print(f"{year}: {rewritten} department files rewritten.", flush=True)
    print(f"Sale files: {before / 1e6:.1f} MB before, {after / 1e6:.1f} MB after.")
    if args.no_publish or args.year:
        return 0
    manifest = json.loads(json.dumps(published))
    manifest["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    (args.exports / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    _publish(args, RunReceipt(), published, [], every_year=True)
    return 0


def _add_history_export(history_root: Path, exports_root: Path, year: int, old_version: int, new_version: int) -> str | None:
    history_file = Path(history_root) / f"millesime={year}" / f"versions={old_version}-{new_version}" / "row_history.parquet"
    if not history_file.exists():
        return None
    target = Path(exports_root) / "history" / str(year) / f"versions={old_version}-{new_version}.parquet"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(history_file, target)
    relative = target.relative_to(exports_root).as_posix()
    manifest_path = Path(exports_root) / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    history_paths = manifest.setdefault("row_history", [])
    if relative not in history_paths:
        history_paths.append(relative)
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return relative


def _is_published(manifest: dict | None, row: dict[str, str]) -> bool:
    """True when the public manifest serves this exact version with its complete bundle."""
    manifest, year = manifest or {}, row["millesime"]
    snapshot = manifest.get("snapshots", {}).get(year, {})
    return bool(
        int(snapshot.get("version", -1)) == int(row["version"])
        and snapshot.get("source_sha256") == row["sha256"]
        and snapshot.get("details") and snapshot.get("raw_source")
        and manifest.get("kpi_files", {}).get(year) and manifest.get("search_files", {}).get(year)
    )


def _is_half_year(name: str) -> bool:
    return re.search(r"[-_]s[12](\.txt)?$", name, re.I) is not None


def _keeps_full_year(name: str, served: dict) -> bool:
    """data.gouv.fr drops the first semester of its oldest year: never lose the full year for it."""
    return bool(served) and _is_half_year(name) and not _is_half_year(served.get("source_name") or served.get("period") or "")


def _preference(publication) -> tuple[bool, str]:
    """A full-year file always wins over a half-year one, then the most recent."""
    return not _is_half_year(publication.name), publication.last_modified


def _is_settled(manifest: dict | None, row: dict[str, str]) -> bool:
    """True when nothing is left to publish for this version: it is served, or a later one is."""
    served = (manifest or {}).get("snapshots", {}).get(row["millesime"], {})
    return _is_published(manifest, row) or int(served.get("version", 0)) > int(row["version"])


def _is_complete_locally(args, row: dict[str, str]) -> bool:
    manifest_path = args.exports / "manifest.json"
    if not manifest_path.exists():
        return False
    manifest, year = json.loads(manifest_path.read_text(encoding="utf-8")), row["millesime"]
    if not _is_published(manifest, row):
        return False
    snapshot = manifest["snapshots"][year]
    files = [*snapshot["details"].values(), snapshot["raw_source"],
             manifest["kpi_files"][year], manifest["search_files"][year]]
    partitions = list((args.parquet / f"millesime={year}" / f"version={row['version']}").glob("dept=*/part-00000.parquet"))
    return len(partitions) >= len(snapshot["details"]) and all((args.exports / path).is_file() for path in files)


def _require_free_disk(args, publication, ratio: int) -> None:
    """Stop before a year whose working files could push the disk below the reserve."""
    if not args.min_free_gib:
        return
    needed = (publication.filesize or DEFAULT_ARCHIVE_BYTES) * ratio
    free = shutil.disk_usage(args.exports).free
    if free - needed < args.min_free_gib * 2**30:
        raise RuntimeError(
            f"Not enough disk for {publication.name}: {free / 2**30:.1f} GiB free, about "
            f"{needed / 2**30:.1f} GiB needed above the {args.min_free_gib:g} GiB reserve"
        )


def _history_counts(history_file: Path) -> dict[str, int]:
    connection = duckdb.connect()
    try:
        return dict(connection.execute(
            "SELECT status, count(*) FROM read_parquet(?) GROUP BY status", [str(history_file)],
        ).fetchall())
    finally:
        connection.close()


def _write_every_year(args, manifest: dict, paths: list[str]) -> list[str]:
    """Rebuild the files that cover every year from the yearly ones: those just written, and those of the host."""
    with tempfile.TemporaryDirectory(prefix="dvf-export-places-", dir=args.exports) as folder:
        def fetch(relative: str) -> Path:
            if relative in paths:
                return args.exports / relative
            target = Path(folder) / relative
            download_export(args.site_url, relative, target)
            return target
        written = write_place_files(manifest, args.exports, fetch)
    (args.exports / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return written


def _publish(args, run: RunReceipt, published: dict | None, paths: list[str], *, every_year: bool = False) -> dict:
    """Upload these exports, manifest last, and return the newly published manifest."""
    manifest = json.loads((args.exports / "manifest.json").read_text(encoding="utf-8"))
    if every_year or any(is_yearly(path) for path in paths):
        paths = [*paths, *_write_every_year(args, manifest, paths)]
    check_manifest_preserved(published, manifest)

    def confirm_unchanged() -> None:
        if read_manifest(args.site_url) != published:
            raise RuntimeError("The public manifest changed during this run; another writer is active")

    previous_stage = run.stage
    run.enter("upload")
    sent = upload_exports(
        args.exports, args.site_url, os.environ.get("DVF_UPLOAD_TOKEN", ""),
        paths=list(dict.fromkeys([*paths, "manifest.json"])), run=run,
        before_manifest=confirm_unchanged,
    )
    print(f"Uploaded {sent} export files; manifest is published last.")
    if args.prune_published:
        for relative in paths:
            if "/version" in relative:  # Immutable public copies; indexes and the manifest stay.
                (args.exports / relative).unlink(missing_ok=True)
    run.enter(previous_stage)
    return manifest


def _command_sync(args, run: RunReceipt | None = None) -> int:
    run = run or RunReceipt()
    if args.force_year and not args.no_publish:
        raise ValueError("--force-year rebuilds a published year and requires --no-publish")
    run.enter("discovery")
    publications = discover_publications(args.dataset_api)
    if not publications:
        raise RuntimeError("The official dataset API returned no DVF transaction resources")
    print(f"Discovered {len(publications)} DVF publications from data.gouv.fr.")
    if args.dry_run:
        for publication in publications:
            print(f"{publication.name} · {publication.filesize or 'unknown size'} bytes · updated {publication.last_modified or 'unknown'}")
        return 0
    if args.force_year:
        publications = [item for item in publications if item.millesime == args.force_year]
        if not publications:
            raise ValueError(f"No current publication for {args.force_year}")

    run.enter("manifest")
    args.exports.mkdir(parents=True, exist_ok=True)
    published = None
    if args.site_url:
        published = fetch_manifest(args.site_url, args.exports)
        if published:
            print(f"Loaded public data manifest with {len(published.get('years', []))} millésimes.")
            if store.is_store(args.site_url) and not args.no_publish and \
                    store.repair_site_manifest(args.site_url, published, args.exports):
                print("Restored the site manifest left ahead or missing by an interrupted run.")
            if dropped := drop_unpublished_versions(args.registry, published):
                print(f"Dropped {dropped} registry entries that were never published.")
            if recovered := merge_published_versions(args.registry, published):
                print(f"Recovered {recovered} registry entries from the public manifest.")
        elif read_registry(args.registry):
            # A missing manifest would otherwise be replaced by one that lists a single year.
            raise RuntimeError("The registry lists versions but the public host has no manifest; restore it first")

    newest = {}
    for publication in publications:
        current = newest.get(publication.millesime)
        if current is None or _preference(publication) > _preference(current):
            newest[publication.millesime] = publication
    run.expect(len(newest), max((item.last_modified for item in newest.values()), default=""))
    changed = False
    for publication in newest.values():
        year = str(publication.millesime)
        forced = args.force_year == publication.millesime
        run.add(years_checked=1)
        if not forced and _keeps_full_year(publication.name, (published or {}).get("snapshots", {}).get(year, {})):
            run.add(years_skipped=1)
            run.next_unit()
            print(f"Kept the full year {year}: {publication.name} covers only one semester.")
            continue
        described = [
            row for row in read_registry(args.registry)
            if row["millesime"] == year and publication.last_modified
            and (row["url"], row["last_modified"]) == (publication.registry_url, publication.last_modified)
        ]
        if not forced and any(_is_settled(published, row) for row in described):
            run.add(years_skipped=1, years_withdrawn=not any(_is_published(published, row) for row in described))
            run.next_unit()
            print(f"Unchanged: {publication.name} (source metadata matches the published version)")
            continue

        run.enter("disk")
        _require_free_disk(args, publication, TRANSACTION_WORKING_RATIO)
        run.enter("download")
        source = download_publication(publication, args.raw_dir / "datagouv")
        run.add(files_downloaded=1)
        run.advance("store")
        run.enter("processing")
        checksum, _ = fingerprint(source)
        registry = read_registry(args.registry)
        known = next((row for row in registry if row["sha256"] == checksum), None)
        if known and not forced:
            if args.site_url:
                unchanged = _is_settled(published, known)
            else:
                unchanged = _is_complete_locally(args, known)
                if unchanged:
                    _audit_ingested_snapshot(source, args.parquet, int(year), int(known["version"]), checksum)
            if unchanged:
                refresh_source_metadata(
                    args.registry, checksum,
                    url=publication.registry_url, last_modified=publication.last_modified,
                )
                run.add(years_skipped=1, years_withdrawn=bool(args.site_url) and not _is_published(published, known))
                run.next_unit()
                print(f"Unchanged: {publication.name}")
                _drop_raw(source)
                continue
            print(f"Resuming incomplete publication: {publication.name} version {known['version']}.")
        version = int(known["version"]) if known else max(
            (int(row["version"]) for row in registry if row["millesime"] == year), default=0
        ) + 1
        if version > 1 and not (args.parquet / f"millesime={year}" / f"version={version - 1}").exists():
            if not published:
                raise FileNotFoundError(f"Previous snapshot for {year} is absent; a public data host is needed to restore it")
            restored = restore_snapshot_year(
                args.site_url, published, args.parquet, args.exports,
                year=int(year), version=version - 1,
            )
            print(f"Restored {restored} previous {year} snapshot objects for comparison.")
        ingest_file(
            source, origin="datagouv", registry_path=args.registry,
            parquet_root=args.parquet, history_root=args.history,
            url=publication.registry_url, last_modified=publication.last_modified,
            on_stored=lambda: run.advance("compare"),
        )
        run.advance("publish")
        metadata = next(row for row in read_registry(args.registry) if row["sha256"] == checksum)
        result = generate_year_exports(
            args.parquet, args.exports, year=int(year), version=version,
            source_name=metadata["name"], source_sha256=checksum,
        )
        files = [*result["files"], publish_raw_source(source, args.exports, year=int(year), version=version)]
        record_snapshot_source(args.exports, metadata)
        _drop_raw(source)
        counts: dict[str, int] = {}
        if version > 1:
            history_file = _add_history_export(args.history, args.exports, int(year), version - 1, version)
            if history_file:
                files.append(history_file)
                counts = _history_counts(args.exports / history_file)
        changed = True
        print(f"Bundle prepared for {year} version {version}: {len(files)} files.")
        if args.site_url and not args.no_publish:
            # Each year is committed on its own: a later failure never loses it.
            published = _publish(args, run, published, files)
            run.add(years_published=1, rows_added=counts.get("added", 0),
                    rows_changed=counts.get("modified", 0), rows_removed=counts.get("removed", 0))
        run.next_unit(published=bool(args.site_url) and not args.no_publish)

    if not changed:
        print("No source changed; no exports were uploaded.")
    elif args.no_publish or not args.site_url:
        print("Exports are local only. Set DVF_SITE_URL and DVF_UPLOAD_TOKEN to publish them.")
    return 0


def _drop_raw(source: Path) -> None:
    if os.environ.get("DVF_EPHEMERAL_RAW") == "1":
        source.unlink(missing_ok=True)


def _command_restore(args) -> int:
    manifest = fetch_manifest(args.site_url, args.exports)
    if manifest is None:
        raise RuntimeError("The public data host has no manifest to restore")
    restored = restore_snapshot_year(
        args.site_url,
        manifest,
        args.parquet,
        args.exports,
        year=args.year,
        version=args.version,
    )
    print(f"Restored {restored} objects for {args.year} version {args.version}.")
    return 0


def _command_sync_geography(args, run: RunReceipt | None = None) -> int:
    run = run or RunReceipt()
    run.enter("geography")
    run.locations()
    publications = discover_geography_publications(args.geo_api)
    if not publications:
        raise RuntimeError("The official geolocation dataset API returned no DVF resources")
    run.locations(len(publications))
    if args.dry_run:
        for publication in publications:
            print(f"{publication.period} · {publication.filesize or 'unknown size'} bytes · updated {publication.last_modified or 'unknown'}")
        return 0
    if not args.site_url:
        raise ValueError("--site-url or DVF_SITE_URL is required to publish geography")

    manifest = fetch_manifest(args.site_url, args.exports)
    if manifest is None:
        raise RuntimeError("The public data host has no manifest for geography publication")
    published = json.loads(json.dumps(manifest))
    current = manifest.setdefault("geography", {})
    history = manifest.setdefault("geography_history", {})
    metadata_changed = published_any = False

    def commit(paths: list[str]) -> None:
        nonlocal published
        manifest["geography_source"] = {
            "name": "DVF géolocalisées (Etalab à partir des données DVF de la DGFiP)",
            "url": GEOGRAPHY_DATASET_URL,
            "license": "Licence Ouverte 2.0",
        }
        manifest["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        manifest_path = Path(args.exports) / "manifest.json"
        temporary_manifest = manifest_path.with_suffix(".json.tmp")
        temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary_manifest.replace(manifest_path)
        published = _publish(args, run, published, paths)

    with tempfile.TemporaryDirectory(prefix="dvf-geography-source-") as temporary_name:
        temporary_root = Path(temporary_name)
        for publication in publications:
            year_key = str(publication.year)
            old = current.get(year_key, {})
            if _keeps_full_year(publication.period, {"period": old["period"]} if old.get("period") else {}):
                run.location_done()
                print(f"Kept the full-year geography: {publication.period} covers only one semester.")
                continue
            if (
                old.get("resource_id") == publication.resource_id
                and old.get("last_modified") == publication.last_modified
                and old.get("filesize") == publication.filesize
                and isinstance(old.get("path"), str)
                and isinstance(old.get("source_path"), str)
                and isinstance(old.get("details"), dict)
                and old.get("details")
            ):
                run.location_done()
                print(f"Unchanged geography: {publication.period}")
                continue

            run.enter("disk")
            _require_free_disk(args, publication, GEOGRAPHY_WORKING_RATIO)
            run.enter("geography")
            source = temporary_root / publication.name
            checksum, _ = download_geography_publication(publication, source)
            if checksum == old.get("source_sha256"):
                updated = {
                    **old,
                    "period": publication.period,
                    "resource_id": publication.resource_id,
                    "title": publication.title,
                    "source_url": publication.url,
                    "last_modified": publication.last_modified,
                    "filesize": publication.filesize,
                }
                if updated != old:
                    current[year_key] = updated
                    metadata_changed = True
                source.unlink()
                run.location_done()
                print(f"Geography bytes unchanged: {publication.period}")
                continue

            snapshot_version = int(manifest.get("snapshots", {}).get(year_key, {}).get("version", 0))
            if snapshot_version and not (
                Path(args.parquet) / f"millesime={year_key}" / f"version={snapshot_version}"
            ).exists():
                # The transaction sync skips unchanged years, so their partitions may not be on disk.
                restore_snapshot_year(
                    args.site_url, published, args.parquet, args.exports,
                    year=publication.year, version=snapshot_version,
                )
            version = int(old.get("version", 0)) + 1
            source_relative = f"geography/sources/{year_key}/version={version}/{publication.name}"
            lookup_root_relative = f"geography/{year_key}/version={version}"
            source_target = Path(args.exports) / source_relative
            source_target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(source, source_target)
            coverage = build_geography_lookup(
                source_target,
                Path(args.exports) / lookup_root_relative,
                args.parquet,
                year=publication.year,
                snapshot_version=snapshot_version or None,
            )
            details = {
                department: f"{lookup_root_relative}/{relative}"
                for department, relative in coverage.pop("details").items()
            }
            entry = {
                "version": version,
                "period": publication.period,
                "resource_id": publication.resource_id,
                "title": publication.title,
                "source_name": publication.name,
                "source_url": publication.url,
                "source_sha256": checksum,
                "source_path": source_relative,
                "last_modified": publication.last_modified,
                "filesize": publication.filesize,
                "path": f"{lookup_root_relative}/",
                "details": details,
                "coverage": coverage,
            }
            year_history = history.setdefault(year_key, [])
            if old and not any(int(item.get("version", -1)) == int(old.get("version", -2)) for item in year_history):
                year_history.append(old)
            year_history.append(entry)
            current[year_key] = entry
            commit([source_relative, *details.values()])
            run.add(geography_published=1)
            run.location_done()
            metadata_changed = False  # Already part of the manifest just published.
            published_any = True
            rate = 100 * coverage["coverage_rate"]
            print(
                f"Published geography {publication.period} v{version}: "
                f"{coverage['rows_with_coordinates']:,}/{coverage['total_rows']:,} rows matched ({rate:.1f}%)."
            )

    if metadata_changed:
        commit([])
    elif not published_any:
        print("No geolocation resource changed; no exports were uploaded.")
    return 0


def _command_weekly(args) -> int:
    """Run both syncs from one state directory and always leave a truthful receipt."""
    state = args.state_dir
    state.mkdir(parents=True, exist_ok=True)
    args.registry = state / "source_files.csv"
    args.raw_dir, args.parquet = state / "raw", state / "parquet"
    args.history, args.exports = state / "row_history", state / "exports"
    args.dry_run = False
    args.dataset_api, args.geo_api = DATASET_API, GEOGRAPHY_DATASET_API

    def terminate(_signal, _frame):
        # Written now: uploads in flight can outlast the grace period before SIGKILL.
        run.finish(interrupted=True)
        raise KeyboardInterrupt

    with (state / ".lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Another refresh already uses this state directory.", file=sys.stderr)
            return 75
        run = RunReceipt(args.receipt or state / "receipt.json", args.ledger or state / "runs.jsonl")
        run.start()
        previous_handler = signal.signal(signal.SIGTERM, terminate)
        try:
            _clean_interrupted_work(args)
            if not args.registry.exists() and args.seed_registry:
                shutil.copyfile(args.seed_registry, args.registry)
            _command_sync(args, run)
            if not args.no_publish:
                _command_sync_geography(args, run)
            run.wrap_up()
            if args.prune_published:
                for directory in (args.raw_dir, args.parquet, args.history):
                    shutil.rmtree(directory, ignore_errors=True)
        except KeyboardInterrupt:
            print("Refresh interrupted; the next run resumes at the first unpublished year.", file=sys.stderr)
            run.finish(interrupted=True)
            return 1
        except Exception:
            traceback.print_exc()
            run.finish(failed=True)
            return 1
        finally:
            signal.signal(signal.SIGTERM, previous_handler)
        print(json.dumps(run.finish()))
    return 0


def _clean_interrupted_work(args) -> None:
    """Remove scratch files a killed run left behind; completed files are kept for resuming."""
    shutil.rmtree(args.raw_dir, ignore_errors=True)
    if os.environ.get("TMPDIR") == str(args.state_dir / "tmp"):
        shutil.rmtree(args.state_dir / "tmp", ignore_errors=True)
        (args.state_dir / "tmp").mkdir()
    for root, pattern in ((args.exports, "dvf-export-*"), (args.parquet, ".dvf-*"),
                          (args.history, "*/*/dvf-compare-*"), (args.exports, "geography/*/*/dvf-geography-*")):
        for path in root.glob(pattern):
            shutil.rmtree(path, ignore_errors=True)


def _add_run_options(command, *, rehearsal: bool = True) -> None:
    command.add_argument("--min-free-gib", type=float, default=0,
                         help="refuse to process a file that could leave less free disk than this")
    command.add_argument("--prune-published", action="store_true",
                         help="delete local copies once the public host serves them")
    if rehearsal:
        command.add_argument("--no-publish", action="store_true", help="build locally and never upload")
        command.add_argument("--force-year", type=int, help="rebuild one published year (needs --no-publish)")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="dvf-explorer")
    commands = parser.add_subparsers(dest="command", required=True)

    ingest = commands.add_parser("ingest", help="register and parse one source snapshot")
    ingest.add_argument("source", type=Path)
    ingest.add_argument("--origin", choices=("kdrive", "datagouv"), required=True)
    ingest.add_argument("--registry", type=Path, default=Path("source_files.csv"))
    ingest.add_argument("--parquet", type=Path, default=Path("parquet"))
    ingest.add_argument("--history", type=Path, default=Path("data/row_history"))
    ingest.add_argument("--url", default="")
    ingest.add_argument("--last-modified", default="")
    ingest.set_defaults(func=_command_ingest)

    archive = commands.add_parser("import-archive", help="import historical local TXT files or ZIP archives")
    archive.add_argument("source", type=Path, help="local archive file or directory")
    archive.add_argument("--registry", type=Path, default=Path("source_files.csv"))
    archive.add_argument("--raw-dir", type=Path, default=Path("data/raw_txt"))
    archive.add_argument("--parquet", type=Path, default=Path("parquet"))
    archive.add_argument("--history", type=Path, default=Path("data/row_history"))
    archive.add_argument("--exports", type=Path, default=Path("exports"))
    archive.add_argument("--no-exports", action="store_true", help="skip public bundles but retain local Parquet")
    archive.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""))
    archive.add_argument("--prune-published", action="store_true", help="delete versioned files once uploaded")
    archive.set_defaults(func=_command_import_archive)

    indicators = commands.add_parser("rebuild-indicators", help="recompute and publish the indicators of every year")
    indicators.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""), required=not bool(os.environ.get("DVF_SITE_URL")))
    indicators.add_argument("--exports", type=Path, default=Path("exports"))
    indicators.set_defaults(func=_command_rebuild_indicators, prune_published=False)

    rewrite = commands.add_parser("rebuild-site-files", help="rewrite the published department files in the current layout")
    rewrite.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""), required=not bool(os.environ.get("DVF_SITE_URL")))
    rewrite.add_argument("--exports", type=Path, default=Path("exports"))
    rewrite.add_argument("--year", type=int, help="only the department files of this year")
    rewrite.add_argument("--workers", type=int, default=3)
    rewrite.add_argument("--no-publish", action="store_true", help="rewrite and compare every file without sending any")
    rewrite.set_defaults(func=_command_rebuild_site_files, prune_published=False)

    sync = commands.add_parser("sync", help="discover every current DVF publication and refresh changed millésimes")
    sync.add_argument("--dataset-api", default=DATASET_API)
    sync.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""))
    sync.add_argument("--registry", type=Path, default=Path("source_files.csv"))
    sync.add_argument("--raw-dir", type=Path, default=Path("data/raw_txt"))
    sync.add_argument("--parquet", type=Path, default=Path("parquet"))
    sync.add_argument("--history", type=Path, default=Path("data/row_history"))
    sync.add_argument("--exports", type=Path, default=Path("exports"))
    sync.add_argument("--dry-run", action="store_true")
    _add_run_options(sync)
    sync.set_defaults(func=_command_sync)

    restore = commands.add_parser("restore", help="restore a published snapshot from the public data host")
    restore.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""), required=not bool(os.environ.get("DVF_SITE_URL")))
    restore.add_argument("--year", type=int, required=True)
    restore.add_argument("--version", type=int, required=True)
    restore.add_argument("--exports", type=Path, default=Path("exports"))
    restore.add_argument("--parquet", type=Path, default=Path("parquet"))
    restore.set_defaults(func=_command_restore)

    geography = commands.add_parser("sync-geography", help="publish current official DVF parcel locations")
    geography.add_argument("--geo-api", default=GEOGRAPHY_DATASET_API)
    geography.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""))
    geography.add_argument("--exports", type=Path, default=Path("exports"))
    geography.add_argument("--parquet", type=Path, default=Path("parquet"))
    geography.add_argument("--dry-run", action="store_true")
    _add_run_options(geography, rehearsal=False)
    geography.set_defaults(func=_command_sync_geography)

    weekly = commands.add_parser("weekly", help="unattended refresh: transactions, geography and run receipt")
    weekly.add_argument("--site-url", default=os.environ.get("DVF_SITE_URL", ""), required=not bool(os.environ.get("DVF_SITE_URL")))
    weekly.add_argument("--state-dir", type=Path, required=True)
    weekly.add_argument("--seed-registry", type=Path, help="initial registry for an empty state directory")
    weekly.add_argument("--receipt", type=Path, help="defaults to <state-dir>/receipt.json")
    weekly.add_argument("--ledger", type=Path, help="run ledger for the daily digest; defaults to <state-dir>/runs.jsonl")
    _add_run_options(weekly)
    weekly.set_defaults(func=_command_weekly)

    parse = commands.add_parser("parse", help="parse one source file into Parquet")
    parse.add_argument("source", type=Path)
    parse.add_argument("--parquet", type=Path, default=Path("parquet"))
    parse.set_defaults(func=lambda args: print(f"Wrote {len(parse_file(args.source, args.parquet))} department partitions.") or 0)

    view = commands.add_parser("view", help="show row count in the Parquet dataset")
    view.add_argument("--parquet", type=Path, default=Path("parquet"))
    view.set_defaults(func=lambda args: _show_view(args.parquet))

    audit = commands.add_parser("audit", help="independently compare a raw source with its Parquet snapshot")
    audit.add_argument("source", type=Path)
    audit.add_argument("--year", type=int, required=True)
    audit.add_argument("--version", type=int, required=True)
    audit.add_argument("--registry", type=Path, default=Path("source_files.csv"))
    audit.add_argument("--parquet", type=Path, default=Path("parquet"))
    audit.add_argument("--manifest", type=Path, default=Path("exports/manifest.json"))
    audit.add_argument("--output", type=Path, help="write the JSON report to this path")
    audit.set_defaults(func=_command_audit)

    args = parser.parse_args(argv)
    return args.func(args)


def _show_view(parquet_root: Path) -> int:
    connection = create_view(parquet_root)
    print(connection.execute("SELECT count(*) FROM dvf").fetchone()[0])
    connection.close()
    return 0


def _command_audit(args) -> int:
    registry_match = next((
        row for row in read_registry(args.registry)
        if int(row["millesime"]) == args.year and int(row["version"]) == args.version
    ), None)
    report = audit_snapshot(
        args.source, args.parquet, year=args.year, version=args.version,
        registry_sha256=registry_match["sha256"] if registry_match else None,
    )
    manifest_sha256 = None
    if args.manifest.is_file():
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        published = manifest.get("snapshot_history", {}).get(str(args.year), [])
        published += [manifest.get("snapshots", {}).get(str(args.year), {})]
        manifest_entry = next(
            (item for item in published if int(item.get("version", -1)) == args.version), None
        )
        manifest_sha256 = manifest_entry.get("source_sha256") if manifest_entry else None
        report["source"]["manifest_sha256"] = manifest_sha256
        if manifest_entry is None:
            report["failures"].append("snapshot_missing_from_manifest")
        elif manifest_entry.get("source_sha256") != report["source"]["sha256"]:
            report["failures"].append("source_manifest_sha256_mismatch")
    if registry_match is None and manifest_sha256 is None:
        report["failures"].append("no_registered_or_published_source_hash")
    report["result"] = "fail" if report["failures"] else "pass"
    print(write_audit(report, args.output), end="")
    return 0 if report["result"] == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())

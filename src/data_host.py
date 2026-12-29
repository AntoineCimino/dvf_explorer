"""Read published snapshot inputs and stream public export files to the Site."""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import http.client
import json
from pathlib import Path, PurePosixPath
import re
import shutil
from threading import Lock
import time
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

from src import store
from src.receipt import RunReceipt


USER_AGENT = "dvf-explorer/0.1 (data host client)"
UPLOAD_ATTEMPTS = 5
UPLOAD_BACKOFF_SECONDS = 5.0
IN_PLACE = r"(kpis|search)/(\d{4}|places|departments/[0-9A-Z]{2,3})\.json\.gz"
RETRYABLE_STATUSES = {408, 429, 500, 502, 503, 504}


class _TransientUploadError(RuntimeError):
    """Upload failure worth retrying (5xx, throttling, network drop)."""


def read_manifest(site_url: str) -> dict | None:
    if store.is_store(site_url):
        manifest = store.read_manifest(site_url)
        if manifest is None:
            return None
    else:
        # The query string only defeats caches; the host ignores it.
        url = f"{site_url.rstrip('/')}/api/data/manifest.json?at={time.time_ns()}"
        request = Request(url, headers={"User-Agent": USER_AGENT, "Cache-Control": "no-cache"})
        try:
            with urlopen(request, timeout=30) as response:
                manifest = json.load(response)
        except Exception as error:
            if getattr(error, "code", None) == 404:
                return None
            raise RuntimeError("Could not read the current public data manifest") from None
    if not isinstance(manifest, dict) or not isinstance(manifest.get("snapshots", {}), dict):
        raise ValueError("The existing data manifest has an unsupported schema")
    return manifest


def fetch_manifest(site_url: str, exports_dir: Path) -> dict | None:
    manifest = read_manifest(site_url)
    if manifest is None:
        return None
    exports_dir = Path(exports_dir)
    exports_dir.mkdir(parents=True, exist_ok=True)
    (exports_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for path in (manifest.get("kpis"), manifest.get("search_index")):
        if isinstance(path, str):
            _download_object(site_url, path, exports_dir / path)
    return manifest


def check_manifest_preserved(published: dict | None, candidate: dict) -> None:
    """Refuse a manifest that would drop anything the host already publishes."""
    def missing(old, new, *path):
        for key in path:
            old, new = old.get(key) or {}, new.get(key) or {}
        return set(old) - set(new)

    published = published or {}
    lost = [key for key in published if key not in candidate]
    for section in ("snapshots", "kpi_files", "search_files", "departments", "geography",
                    "snapshot_history", "geography_history"):
        lost += [f"{section}/{key}" for key in missing(published, candidate, section)]
    for section in ("snapshot_history", "geography_history"):
        for year, entries in (published.get(section) or {}).items():
            kept = {int(item["version"]) for item in (candidate.get(section) or {}).get(year, [])}
            lost += [f"{section}/{year}" for item in entries if int(item["version"]) not in kept]
    for section in ("snapshots", "geography"):
        for year, entry in (published.get(section) or {}).items():
            served = (candidate.get(section) or {}).get(year) or {}
            if int(served.get("version", 0)) < int(entry.get("version", 0)):
                lost.append(f"{section}/{year} version {entry['version']}")
    lost += set(published.get("row_history") or []) - set(candidate.get("row_history") or [])
    if lost:
        raise ValueError(f"Refusing to publish a manifest that drops {len(lost)} published entries: {sorted(lost)[:5]}")


def restore_snapshot_year(
    site_url: str,
    manifest: dict,
    parquet_root: Path,
    exports_root: Path,
    *,
    year: int,
    version: int,
) -> int:
    saved = None
    for candidate in manifest.get("snapshot_history", {}).get(str(year), []):
        if int(candidate.get("version", -1)) == version:
            saved = candidate
            break
    if saved is None:
        current = manifest.get("snapshots", {}).get(str(year), {})
        if int(current.get("version", -1)) == version:
            saved = current
    if saved is None:
        raise ValueError(f"Published snapshot for {year} has no version {version}")
    details = saved.get("details", {})
    if not details:
        raise ValueError(f"Published snapshot for {year} has no department files")
    restored = 0
    exports_root = Path(exports_root)
    raw_source = saved.get("raw_source")
    if raw_source:
        raw_source = _safe_relative(raw_source)
        raw_target = exports_root / raw_source
        _download_object(site_url, raw_source, raw_target)
        expected_sha256 = saved.get("source_sha256")
        if expected_sha256:
            digest = hashlib.sha256()
            try:
                with gzip.open(raw_target, "rb") as source:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(chunk)
            except (OSError, EOFError):
                raw_target.unlink(missing_ok=True)
                raise ValueError(f"Restored source archive for {year} version {version} is invalid") from None
            if digest.hexdigest() != expected_sha256:
                raw_target.unlink(missing_ok=True)
                raise ValueError(f"Restored source checksum for {year} version {version} does not match the manifest")
        restored += 1
    # A version directory must be complete whenever it exists: comparisons and coverage
    # trust it, and missing departments would be published as added or removed rows.
    snapshot_dir = Path(parquet_root) / f"millesime={year}" / f"version={version}"
    staging = snapshot_dir.with_name(f".restore-{version}")
    shutil.rmtree(staging, ignore_errors=True)
    try:
        for department, relative in details.items():
            if not re.fullmatch(r"[0-9A-Za-z]{1,3}", str(department)):
                raise ValueError("Invalid department code in public manifest")
            _safe_relative(relative)
            _download_object(site_url, relative, staging / f"dept={department}" / "part-00000.parquet")
            restored += 1
        shutil.rmtree(snapshot_dir, ignore_errors=True)
        staging.replace(snapshot_dir)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    history_prefix = f"history/{year}/"
    for relative in manifest.get("row_history", []) or []:
        if isinstance(relative, str) and relative.startswith(history_prefix):
            relative = _safe_relative(relative)
            _download_object(site_url, relative, exports_root / relative)
            restored += 1
    return restored


def _safe_relative(value: str) -> str:
    path = PurePosixPath(value)
    if path.is_absolute() or not path.parts or any(part in {".", ".."} for part in path.parts):
        raise ValueError("Invalid export path in public manifest")
    return path.as_posix()


def _download_object(site_url: str, relative: str, target: Path) -> None:
    relative = _safe_relative(relative)
    if store.is_store(site_url):
        return store.download(site_url, relative, target)
    url = site_url.rstrip("/") + "/api/data/" + "/".join(quote(part, safe="") for part in relative.split("/"))
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.name}.download")
    try:
        request = Request(url, headers={"User-Agent": USER_AGENT})
        with urlopen(request, timeout=120) as response, temporary.open("wb") as output:
            while chunk := response.read(1024 * 1024):
                output.write(chunk)
        temporary.replace(target)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise RuntimeError(f"Could not download published export {relative}") from None


def download_export(site_url: str, relative: str, target: Path) -> None:
    _download_object(site_url, relative, target)


def publish_file(site_url: str, relative: str, source: Path, token: str) -> bool:
    """Send one file unless the host already holds the same bytes. The manifest is not concerned."""
    return _upload_unless_published(site_url, _safe_relative(relative), source, token)


def _content_type(path: Path) -> tuple[str, str | None]:
    if path.suffix == ".parquet":
        return "application/vnd.apache.parquet", None
    if path.name.endswith(".json.gz"):
        return "application/json", "gzip"
    if path.suffix == ".gz":
        return "application/gzip", None
    return "application/json; charset=utf-8", None


def _upload_once(site_url: str, relative: str, source: Path, token: str) -> None:
    parts = urlsplit(site_url)
    if parts.scheme != "https" or not parts.hostname:
        raise ValueError("Data host must be an HTTPS URL")
    relative = _safe_relative(relative)
    request_path = "/api/upload/" + "/".join(quote(part, safe="") for part in relative.split("/"))
    connection = http.client.HTTPSConnection(parts.hostname, parts.port or 443, timeout=300)
    content_type, content_encoding = _content_type(source)
    try:
        connection.putrequest("PUT", request_path)
        connection.putheader("Authorization", f"Bearer {token}")
        connection.putheader("Content-Type", content_type)
        if content_encoding:
            connection.putheader("Content-Encoding", content_encoding)
        connection.putheader("Transfer-Encoding", "chunked")
        connection.endheaders()
        with source.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                connection.send(f"{len(chunk):X}\r\n".encode("ascii"))
                connection.send(chunk)
                connection.send(b"\r\n")
        connection.send(b"0\r\n\r\n")
        response = connection.getresponse()
        response.read(4096)
        if response.status in RETRYABLE_STATUSES:
            raise _TransientUploadError(f"Upload failed with HTTP {response.status} for {relative}")
        if response.status not in {200, 201, 204}:
            raise RuntimeError(f"Upload failed with HTTP {response.status} for {relative}")
    except OSError as error:
        raise _TransientUploadError(f"Upload connection error for {relative}: {type(error).__name__}") from None
    finally:
        connection.close()


def _upload_one(site_url: str, relative: str, source: Path, token: str) -> None:
    """Upload one file, retrying transient failures (PUT is idempotent)."""
    if store.is_store(site_url):
        return store.upload(site_url, relative, source)
    for attempt in range(1, UPLOAD_ATTEMPTS + 1):
        try:
            return _upload_once(site_url, relative, source, token)
        except _TransientUploadError:
            if attempt == UPLOAD_ATTEMPTS:
                raise
            time.sleep(UPLOAD_BACKOFF_SECONDS * 2 ** (attempt - 1))


def _file_md5(path: Path) -> str:
    with Path(path).open("rb") as source:
        return hashlib.file_digest(source, lambda: hashlib.md5(usedforsecurity=False)).hexdigest()


def _remote_md5(site_url: str, relative: str) -> str | None:
    """MD5 of a published object, or None if absent/unknown (never raises).

    R2 exposes the MD5 of single-part uploads as the object ETag. Compressed JSON
    responses carry a weak ETag with the same digest. The private store has no digest,
    so its bytes are read back; there, only a missing file gives None.
    """
    if store.is_store(site_url):
        return store.remote_md5(site_url, _safe_relative(relative))
    url = site_url.rstrip("/") + "/api/data/" + "/".join(quote(part, safe="") for part in _safe_relative(relative).split("/"))
    try:
        request = Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        with urlopen(request, timeout=30) as response:
            etag = (response.headers.get("ETag") or "").removeprefix("W/").strip('"').lower()
            return etag if re.fullmatch(r"[0-9a-f]{32}", etag) else None
    except Exception:
        return None


def _upload_unless_published(site_url: str, relative: str, source: Path, token: str) -> bool:
    """Upload unless the host already serves the same bytes. Returns True if uploaded.

    Only the remote MD5 is proof: a failed run may have left other bytes at this path.
    """
    if _remote_md5(site_url, relative) == _file_md5(source):
        return False
    _upload_one(site_url, relative, source, token)
    return True


def upload_exports(
    exports_dir: Path,
    site_url: str,
    token: str,
    *,
    paths: list[str] | None = None,
    run: RunReceipt | None = None,
    before_manifest: Callable[[], None] | None = None,
) -> int:
    """Stream changed local files; publish manifest last as the commit marker.

    Returns the number of files sent. ``run`` is updated file by file, so its
    counters stay accurate when an upload fails part-way.
    """
    run = run or RunReceipt()
    if not token and not store.is_store(site_url):
        raise ValueError("DVF_UPLOAD_TOKEN is required to publish data exports")
    root = Path(exports_dir)
    if paths is None:
        files = sorted(path for path in root.rglob("*") if path.is_file() and not path.name.endswith(".tmp"))
    else:
        files = []
        for relative in paths:
            safe_path = _safe_relative(relative)
            candidate = root.joinpath(*PurePosixPath(safe_path).parts)
            if not candidate.is_file():
                raise FileNotFoundError(f"Missing export file: {safe_path}")
            files.append(candidate)
    files.sort(key=lambda path: (path.name == "manifest.json", path.as_posix()))
    manifest_files = [path for path in files if path.name == "manifest.json"]
    # Indicators and lists of places are overwritten in place, so they go live at once:
    # send them last, next to the manifest, once everything else has succeeded.
    in_place = [path for path in files if re.fullmatch(IN_PLACE, path.relative_to(root).as_posix())]
    data_files = [path for path in files if path not in {*manifest_files, *in_place}]
    lock = Lock()
    counts = {True: 0, False: 0}

    def send(path: Path) -> None:
        uploaded = _upload_unless_published(site_url, path.relative_to(root).as_posix(), path, token)
        with lock:
            counts[uploaded] += 1
            run.add(**{"files_uploaded" if uploaded else "files_skipped": 1})

    def send_all(paths: list[Path]) -> None:
        pool = ThreadPoolExecutor(max_workers=4)
        try:
            for future in [pool.submit(send, path) for path in paths]:
                future.result()
        finally:
            pool.shutdown(cancel_futures=True)

    send_all(data_files)
    if before_manifest:
        before_manifest()
    send_all(in_place)
    for path in manifest_files:
        _upload_one(site_url, path.relative_to(root).as_posix(), path, token)
        run.add(files_uploaded=1)
    if counts[False]:
        print(f"Skipped {counts[False]} files already published with identical content.")
    return counts[True] + len(manifest_files)

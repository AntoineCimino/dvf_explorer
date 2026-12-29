"""Private data store: one kDrive folder reached through a relay limited to that folder.

The relay is a WebDAV server started on the host for one run (docs/vps_hosting.md). This client
never holds a kDrive credential, only the relay's single-use password.

``private/`` holds the authoritative manifest, the official source files and the comparisons.
``site/`` holds only what the pages read, and is the only folder the web server can see.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from http.client import HTTPException
from pathlib import Path, PurePosixPath
from threading import Lock
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


ATTEMPTS = 5
BACKOFF_SECONDS = 5.0
# The relay reports a kDrive failure as 403, 404, 405 or 409, like a real refusal. Only a wrong
# password (401) or an invalid request (400) is certain, so everything else is tried again.
FINAL = {400, 401}
PRIVATE_PREFIXES = ("sources/", "geography/sources/", "history/")
SITE_PREFIXES = ("details/", "geography/", "kpis/", "search/")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args):
        return None  # The password must never follow a redirect to another host.


_opener = build_opener(ProxyHandler({}), _NoRedirect)
_folders: set[str] = set()
_folders_lock = Lock()


def is_store(url: str) -> bool:
    return urlsplit(url).scheme == "http"


def location(relative: str) -> str:
    """Folder of an export. An unknown kind of file is refused rather than exposed."""
    path = PurePosixPath(relative)
    if path.is_absolute() or not path.parts or any(part in {".", ".."} for part in path.parts) or "\\" in relative:
        raise ValueError("Invalid export path")
    relative = path.as_posix()
    if relative == "manifest.json" or relative.startswith(PRIVATE_PREFIXES):
        return f"private/{relative}"
    if relative.startswith(SITE_PREFIXES):
        return f"site/{relative}"
    raise ValueError(f"No store folder is defined for {path.parts[0]}")


def site_manifest(manifest: dict) -> dict:
    """What the pages need, listed field by field: a new private field stays private by default."""
    def pick(entry: dict, *names: str) -> dict:
        return {name: entry[name] for name in names if name in entry}

    public = pick(manifest, "contract_version", "generated_at", "years", "kpis", "search_index",
                  "kpi_files", "search_files", "places", "trends")
    public["departments"] = {code: pick(entry, "details") for code, entry in manifest.get("departments", {}).items()}
    for name in ("source", "geography_source"):
        if name in manifest:
            public[name] = pick(manifest[name], "name", "url", "license")
    public["snapshots"] = {year: pick(entry, "version", "source_name", "details")
                           for year, entry in manifest.get("snapshots", {}).items()}
    public["geography"] = {
        year: {**pick(entry, "version", "period", "details"),
               "coverage": pick(entry.get("coverage", {}), "total_rows", "rows_with_parcel",
                                "rows_with_coordinates", "coverage_rate")}
        for year, entry in manifest.get("geography", {}).items()}
    return public


def _open(store_url: str, method: str, path: str, *, data=None, headers=None):
    password = os.environ.get("DVF_STORE_PASSWORD", "")
    if not password:
        raise ValueError("DVF_STORE_PASSWORD is required to use the private store")
    credential = base64.b64encode(f"dvf:{password}".encode()).decode()
    request = Request(f"{store_url.rstrip('/')}/{quote(path)}", data=data, method=method,
                      headers={"Authorization": f"Basic {credential}", **(headers or {})})
    return _opener.open(request, timeout=300)


def _retry(action, what: str):
    for attempt in range(1, ATTEMPTS + 1):
        try:
            return action()
        except HTTPError as error:
            if error.code in FINAL or attempt == ATTEMPTS:
                raise RuntimeError(f"The data store answered HTTP {error.code} for {what}") from None
        except (OSError, HTTPException) as error:
            if attempt == ATTEMPTS:
                raise RuntimeError(f"The data store failed for {what}: {type(error).__name__}") from None
        time.sleep(BACKOFF_SECONDS * 2 ** (attempt - 1))


def _chunks(response):
    """Body of a response; an interrupted one is an error, never a short file."""
    expected, received = response.headers.get("Content-Length"), 0
    while chunk := response.read(1024 * 1024):
        received += len(chunk)
        yield chunk
    if expected is not None and received != int(expected):
        raise OSError("The data store closed the connection early")


def _md5(store_url: str, path: str) -> str | None:
    digest = hashlib.md5(usedforsecurity=False)
    try:
        with _open(store_url, "GET", path) as response:
            for chunk in _chunks(response):
                digest.update(chunk)
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
    return digest.hexdigest()


def remote_md5(store_url: str, relative: str) -> str | None:
    """MD5 of the bytes read back from kDrive. None means absent or unreadable: send it again."""
    path = location(relative)
    return _retry(lambda: _md5(store_url, path), path)


def _read_json(store_url: str, path: str) -> dict | None:
    """None only when the file is still absent after every attempt: a failure can look like a 404."""
    def read():
        with _open(store_url, "GET", path) as response:
            return json.loads(b"".join(_chunks(response)))
    for attempt in range(1, ATTEMPTS + 1):
        try:
            return read()
        except HTTPError as error:
            if error.code in FINAL or (attempt == ATTEMPTS and error.code != 404):
                raise RuntimeError(f"The data store answered HTTP {error.code} for {path}") from None
        except (OSError, HTTPException) as error:
            if attempt == ATTEMPTS:
                raise RuntimeError(f"The data store failed for {path}: {type(error).__name__}") from None
        if attempt < ATTEMPTS:
            time.sleep(BACKOFF_SECONDS * 2 ** (attempt - 1))
    return None


def read_manifest(store_url: str) -> dict | None:
    manifest = _read_json(store_url, "private/manifest.json")
    if manifest is None:
        # The relay deletes the old file before renaming the new one, so a run killed in between
        # leaves only the verified upload.
        try:
            manifest = _read_json(store_url, "private/.manifest.json.upload")
        except ValueError:
            manifest = None
    return manifest


def repair_site_manifest(store_url: str, manifest: dict, scratch: Path) -> bool:
    """Bring the pages back to the committed manifest after a run killed between the two writes."""
    expected = site_manifest(manifest)
    if _read_json(store_url, "site/manifest.json") == expected:
        return False
    _put_json(store_url, "site/manifest.json", expected, scratch)
    return True


def download(store_url: str, relative: str, target: Path) -> None:
    path = location(relative)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.name}.download")

    def fetch():
        with _open(store_url, "GET", path) as response, temporary.open("wb") as output:
            for chunk in _chunks(response):
                output.write(chunk)
    try:
        _retry(fetch, path)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def recover(store_url: str, relative: str, target: Path) -> bool:
    """Fetch what a run killed while replacing a file left behind: the old file is gone, the new one not renamed.

    False when the file is in place, or when nothing was left. The caller checks the content and sends it again.
    """
    if remote_md5(store_url, relative) is not None:
        return False
    path = PurePosixPath(location(relative))
    left = path.with_name(f".{path.name}.upload").as_posix()
    if _retry(lambda: _md5(store_url, left), left) is None:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)

    def fetch():
        with _open(store_url, "GET", left) as response, target.open("wb") as output:
            for chunk in _chunks(response):
                output.write(chunk)
    _retry(fetch, left)
    return True


def _make_folders(store_url: str, path: str) -> None:
    parents = [parent.as_posix() for parent in reversed(PurePosixPath(path).parents) if parent.parts]
    with _folders_lock:
        for folder in parents:
            if f"{store_url} {folder}" in _folders:
                continue
            try:
                _open(store_url, "MKCOL", folder).close()
            except HTTPError as error:
                if error.code != 405:  # 405: the folder already exists.
                    raise
            _folders.add(f"{store_url} {folder}")


def _put(store_url: str, path: str, source: Path) -> None:
    """Send under a temporary name, read it back, then rename.

    The relay's rename deletes the old file first, even when there is nothing to rename. So each
    attempt first checks whether the previous one had succeeded, then sends the file again: the
    rename never runs without a verified upload, and the local copy can always replace a loss.
    """
    with source.open("rb") as stream:
        expected = hashlib.file_digest(stream, lambda: hashlib.md5(usedforsecurity=False)).hexdigest()
    target = PurePosixPath(path)
    temporary = target.with_name(f".{target.name}.upload").as_posix()
    retrying = False

    def send():
        nonlocal retrying
        if retrying:
            if _md5(store_url, path) == expected:
                return
            with _folders_lock:
                _folders.clear()  # A failed MKCOL can look like an existing folder.
        retrying = True
        _make_folders(store_url, path)
        with source.open("rb") as stream:
            _open(store_url, "PUT", temporary, data=stream,
                  headers={"Content-Length": str(source.stat().st_size),
                           "Content-Type": "application/octet-stream"}).close()
        if _md5(store_url, temporary) != expected:
            raise OSError("The data store returned different bytes")
        _open(store_url, "MOVE", temporary, headers={
            "Destination": f"{store_url.rstrip('/')}/{quote(path)}", "Overwrite": "T"}).close()
    _retry(send, path)


def _put_json(store_url: str, path: str, value: dict, scratch: Path) -> None:
    local = Path(scratch) / ".site-manifest.json"
    try:
        local.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        _put(store_url, path, local)
    finally:
        local.unlink(missing_ok=True)


def upload(store_url: str, relative: str, source: Path) -> None:
    if relative == "manifest.json":
        # The private manifest is the commit marker, so it goes last. If the run stops in between,
        # the next one restores the site manifest and publishes the year again.
        manifest = json.loads(source.read_text(encoding="utf-8"))
        _put_json(store_url, "site/manifest.json", site_manifest(manifest), source.parent)
    _put(store_url, location(relative), source)

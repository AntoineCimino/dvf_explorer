"""The private store client against a real HTTP server that behaves like the WebDAV relay."""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from urllib.parse import unquote, urlsplit

import pytest

from src import data_host, store
from tests.test_weekly import world  # noqa: F401 (fixture)

REAL = {name: getattr(data_host, name) for name in ("read_manifest", "_upload_one", "_remote_md5", "_download_object")}


@pytest.fixture
def relay(monkeypatch):
    files, folders, log, fail, lost = {}, {""}, [], [], []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, code, body=b""):
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def handle_any(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            path = unquote(self.path).strip("/")
            log.append((self.command, path))
            if self.headers.get("Authorization") != "Basic " + base64.b64encode(b"dvf:secret").decode():
                return self.reply(401)
            if fail and fail[0][:2] == (self.command, path):
                return self.reply(fail.pop(0)[2])
            parent = path.rpartition("/")[0]
            if self.command == "GET":
                return self.reply(200, files[path]) if path in files else self.reply(404)
            if self.command == "MKCOL":
                if path in folders:
                    return self.reply(405)
                folders.add(path)
                return self.reply(201 if parent in folders else 409)
            if self.command == "MOVE":  # Same as rclone: the old file goes first, then the rename may fail.
                target = unquote(urlsplit(self.headers["Destination"]).path).strip("/")
                files.pop(target, None)
                if path not in files:
                    return self.reply(403)
                files[target] = files.pop(path)
                return self.reply(lost.pop(0) if lost else 204)
            if self.command == "PUT":
                if parent not in folders:
                    return self.reply(409)
                files[path] = body
                return self.reply(201)

        do_GET = do_PUT = do_MKCOL = do_MOVE = handle_any

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("DVF_STORE_PASSWORD", "secret")
    monkeypatch.setattr(store, "BACKOFF_SECONDS", 0)
    store._folders.clear()

    class Relay:
        url = f"http://127.0.0.1:{server.server_port}"
    Relay.files, Relay.log, Relay.fail, Relay.lost = files, log, fail, lost
    yield Relay
    server.shutdown()
    server.server_close()


MANIFEST = {
    "contract_version": "1.0", "generated_at": "x", "years": ["2024"], "kpis": "kpis/index-1.json",
    "search_index": "search/index-1.json", "kpi_files": {"2024": "kpis/2024.json.gz"},
    "search_files": {"2024": "search/2024.json.gz"}, "places": "search/places.json.gz",
    "trends": {"75": "kpis/departments/75.json.gz"}, "departments": {"75": {"details": {"2024": "details/2024/version=1/75.parquet"}}},
    "snapshots": {"2024": {"version": 1, "source_name": "v.txt", "source_sha256": "s", "source_url": "https://u",
                           "raw_source": "sources/2024/version=1/v.txt.gz", "details": {"75": "details/2024/version=1/75.parquet"}}},
    "snapshot_history": {"2024": [{"version": 1, "raw_source": "sources/2024/version=1/v.txt.gz",
                                   "details": {"75": "details/2024/version=1/75.parquet"}}]},
    "geography": {"2024": {"version": 1, "period": "2024", "source_path": "geography/sources/2024/version=1/g.csv.gz",
                           "source_url": "https://u", "details": {"75": "geography/2024/version=1/75.parquet"}, "coverage": {}}},
    "row_history": ["history/2024/versions=1-2.parquet"], "future_private_field": "sources/x",
}


@pytest.mark.parametrize("relative, folder", [
    ("manifest.json", "private"), ("sources/2024/version=1/a.txt.gz", "private"),
    ("geography/sources/2024/version=1/a.csv.gz", "private"), ("history/2024/versions=1-2.parquet", "private"),
    ("details/2024/version=1/75.parquet", "site"), ("geography/2024/version=1/75.parquet", "site"),
    ("kpis/2024.json.gz", "site"), ("search/2024.json.gz", "site"),
])
def test_only_page_files_go_to_the_site_folder(relative, folder):
    assert store.location(relative) == f"{folder}/{relative}"


@pytest.mark.parametrize("relative", ["other/file", "../private/a", "details/../sources/a", "/details/a", "", "details\\a"])
def test_unknown_or_unsafe_paths_are_refused(relative):
    with pytest.raises(ValueError):
        store.location(relative)


def test_site_manifest_reveals_no_source_file():
    text = json.dumps(store.site_manifest(MANIFEST))
    assert not [word for word in ("sources/", "raw_source", "source_path", "sha256", "history", "https://u", "future") if word in text]
    # Named one by one: without them the page has neither places nor trends.
    assert not [name for name in ("details/2024/version=1/75.parquet", "search/places.json.gz", "kpis/departments/75.json.gz") if name not in text]


def test_upload_is_verified_renamed_and_readable(relay, tmp_path):
    source = tmp_path / "a"
    source.write_bytes(b"data")
    relay.fail.append(("PUT", "site/details/2024/version=1/.75.parquet.upload", 503))
    data_host._upload_one(relay.url, "details/2024/version=1/75.parquet", source, "")
    assert relay.files == {"site/details/2024/version=1/75.parquet": b"data"}
    assert data_host._remote_md5(relay.url, "details/2024/version=1/75.parquet") == data_host._file_md5(source)
    assert data_host._remote_md5(relay.url, "details/2024/version=1/76.parquet") is None
    data_host._download_object(relay.url, "details/2024/version=1/75.parquet", tmp_path / "b")
    assert (tmp_path / "b").read_bytes() == b"data"


def test_corrupted_upload_never_replaces_the_published_file(relay, tmp_path, monkeypatch):
    source = tmp_path / "a"
    source.write_bytes(b"new")
    relay.files["site/kpis/2024.json.gz"] = b"old"
    monkeypatch.setattr(store, "_md5", lambda *_args: "0" * 32)
    with pytest.raises(RuntimeError, match="kpis/2024"):
        store.upload(relay.url, "kpis/2024.json.gz", source)
    assert relay.files["site/kpis/2024.json.gz"] == b"old"


def test_private_manifest_is_written_after_the_site_one(relay, tmp_path):
    source = tmp_path / "manifest.json"
    source.write_text(json.dumps(MANIFEST))
    store.upload(relay.url, "manifest.json", source)
    assert [path for method, path in relay.log if method == "MOVE"] == [
        "site/.manifest.json.upload", "private/.manifest.json.upload"]
    assert store.read_manifest(relay.url) == MANIFEST
    assert json.loads(relay.files["site/manifest.json"]) == store.site_manifest(MANIFEST)


def test_refused_password_is_an_error_not_an_empty_store(relay, monkeypatch):
    monkeypatch.setenv("DVF_STORE_PASSWORD", "wrong")
    with pytest.raises(RuntimeError, match="401"):
        data_host.read_manifest(relay.url)
    with pytest.raises(RuntimeError, match="401"):
        data_host._remote_md5(relay.url, "kpis/2024.json.gz")


def test_weekly_run_resumes_and_keeps_sources_private(relay, world, monkeypatch, tmp_path):  # noqa: F811
    from src import main as cli
    for module, name in ((cli, "read_manifest"), (data_host, "read_manifest"), (data_host, "_upload_one"),
                         (data_host, "_remote_md5"), (data_host, "_download_object")):
        monkeypatch.setattr(module, name, REAL[name])
    monkeypatch.delenv("DVF_UPLOAD_TOKEN")

    def run():
        return cli.main(["weekly", "--site-url", relay.url, "--state-dir", str(world.state), "--prune-published"])
    relay.fail += [("PUT", "site/details/2023/version=1/.75.parquet.upload", 403)] * store.ATTEMPTS
    assert run() == 1
    assert store.read_manifest(relay.url)["years"] == ["2024"]
    assert run() == 0
    assert store.read_manifest(relay.url)["years"] == ["2023", "2024"]
    before = dict(relay.files)
    assert run() == 0
    assert relay.files == before
    world.prices[2024], world.stamps[2024] = "250000,00", "b"  # A new version needs the previous one back.
    assert run() == 0
    assert store.read_manifest(relay.url)["snapshots"]["2024"]["version"] == 2
    exposed = [path for path in relay.files if path.startswith("site/")]
    assert not [path for path in exposed if "source" in path or "history" in path]
    assert b"sources/" not in relay.files["site/manifest.json"]
    assert not [path for path in relay.files if path.endswith(".upload")]


@pytest.mark.parametrize("code", [403, 502])
def test_lost_rename_answer_does_not_delete_the_new_file(relay, tmp_path, code):
    source = tmp_path / "a"
    source.write_bytes(b"new")
    relay.files["site/kpis/2024.json.gz"] = b"old"
    relay.lost.append(code)
    store.upload(relay.url, "kpis/2024.json.gz", source)
    assert relay.files == {"site/kpis/2024.json.gz": b"new"}


def test_relay_failures_that_look_like_refusals_are_retried(relay, tmp_path):
    source = tmp_path / "a"
    source.write_bytes(b"new")
    relay.fail += [("MKCOL", "site", 405), ("PUT", "site/kpis/.2024.json.gz.upload", 405),
                   ("GET", "site/kpis/.2024.json.gz.upload", 404), ("MOVE", "site/kpis/.2024.json.gz.upload", 403)]
    store.upload(relay.url, "kpis/2024.json.gz", source)
    assert relay.files == {"site/kpis/2024.json.gz": b"new"}


def test_manifest_survives_a_false_404_and_a_kill_during_the_rename(relay):
    relay.files["private/manifest.json"] = json.dumps(MANIFEST).encode()
    relay.fail.append(("GET", "private/manifest.json", 404))
    assert store.read_manifest(relay.url) == MANIFEST
    relay.files["private/.manifest.json.upload"] = relay.files.pop("private/manifest.json")
    assert store.read_manifest(relay.url) == MANIFEST
    relay.files["private/.manifest.json.upload"] = b'{"years": ["20'
    assert store.read_manifest(relay.url) is None


def test_site_manifest_left_ahead_by_a_kill_is_restored(relay, tmp_path):
    relay.files["site/manifest.json"] = b'{"years": ["2024", "2025"]}'
    assert store.repair_site_manifest(relay.url, MANIFEST, tmp_path) is True
    assert json.loads(relay.files["site/manifest.json"]) == store.site_manifest(MANIFEST)
    assert store.repair_site_manifest(relay.url, MANIFEST, tmp_path) is False


def test_a_rewrite_killed_between_delete_and_rename_is_put_back(relay, world, monkeypatch, tmp_path):  # noqa: F811
    from src import main as cli
    from tests.test_places import former_layout
    for module, name in ((cli, "read_manifest"), (data_host, "read_manifest"), (data_host, "_upload_one"),
                         (data_host, "_remote_md5"), (data_host, "_download_object")):
        monkeypatch.setattr(module, name, REAL[name])
    assert cli.main(["weekly", "--site-url", relay.url, "--state-dir", str(world.state), "--prune-published"]) == 0
    lost, other = (f"site/details/{year}/version=1/75.parquet" for year in (2024, 2023))
    local = tmp_path / "former.parquet"
    local.write_bytes(relay.files[other])
    former_layout(local)
    relay.files[other] = former = local.read_bytes()
    relay.files["site/details/2024/version=1/.75.parquet.upload"] = kept = relay.files.pop(lost)
    command = ["rebuild-site-files", "--site-url", relay.url, "--exports", str(tmp_path / "work")]
    assert cli.main([*command, "--year", "2024"]) == 0  # Only this year, and the manifest is left alone.
    assert relay.files[lost] == kept and relay.files[other] == former
    assert cli.main(command) == 0
    assert relay.files[lost] == kept and len(relay.files[other]) and relay.files[other] != former
    assert not [path for path in relay.files if path.endswith(".upload")]
    # A file cut while it was sent is not taken for a good one.
    relay.files["site/details/2024/version=1/.75.parquet.upload"] = relay.files.pop(lost)[:200]
    with pytest.raises(Exception, match="(?i)parquet"):
        cli.main(command)
    assert lost not in relay.files

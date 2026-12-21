import hashlib
from pathlib import Path

import pytest

from src import data_host


def test_upload_retries_transient_errors(monkeypatch, tmp_path: Path):
    calls = []

    def flaky(site_url, relative, source, token):
        calls.append(relative)
        if len(calls) < 3:
            raise data_host._TransientUploadError("HTTP 502")

    monkeypatch.setattr(data_host, "_upload_once", flaky)
    monkeypatch.setattr(data_host.time, "sleep", lambda _: None)
    data_host._upload_one("https://x.test", "a.parquet", tmp_path / "a", "t")
    assert len(calls) == 3


def test_upload_gives_up_after_max_attempts(monkeypatch, tmp_path: Path):
    def always(*args):
        raise data_host._TransientUploadError("HTTP 502")

    monkeypatch.setattr(data_host, "_upload_once", always)
    monkeypatch.setattr(data_host.time, "sleep", lambda _: None)
    with pytest.raises(data_host._TransientUploadError):
        data_host._upload_one("https://x.test", "a.parquet", tmp_path / "a", "t")


def test_upload_does_not_retry_client_errors(monkeypatch, tmp_path: Path):
    calls = []

    def denied(*args):
        calls.append(1)
        raise RuntimeError("Upload failed with HTTP 403")

    monkeypatch.setattr(data_host, "_upload_once", denied)
    with pytest.raises(RuntimeError):
        data_host._upload_one("https://x.test", "a.parquet", tmp_path / "a", "t")
    assert len(calls) == 1


def test_only_an_identical_remote_digest_skips_an_upload(monkeypatch, tmp_path: Path):
    f = tmp_path / "a.parquet"
    f.write_bytes(b"12345")
    uploaded = []
    monkeypatch.setattr(data_host, "_upload_one", lambda *a: uploaded.append(a))
    for digest, sent in ((hashlib.md5(b"12345").hexdigest(), False), (hashlib.md5(b"54321").hexdigest(), True), (None, True)):
        monkeypatch.setattr(data_host, "_remote_md5", lambda *a, d=digest: d)
        assert data_host._upload_unless_published("https://x.test", "details/2024/version=1/75.parquet", f, "t") is sent
    assert len(uploaded) == 2


def test_remote_md5_reads_weak_and_strong_etags(monkeypatch):
    class Response:
        def __init__(self, etag):
            self.headers = {"ETag": etag}
        def __enter__(self):
            return self
        def __exit__(self, *_):
            return False

    digest = "d2aac70f5c66c0c1e8165236953082e0"
    for etag, expected in ((f'"{digest}"', digest), (f'W/"{digest}"', digest), (f'"{digest}-3"', None)):
        monkeypatch.setattr(data_host, "urlopen", lambda *a, e=etag, **k: Response(e))
        assert data_host._remote_md5("https://x.test", "a") == expected


def test_manifest_that_drops_published_entries_is_refused():
    old = {"snapshots": {"2023": {}, "2024": {"version": 2}}, "geography": {"2023": {}},
           "snapshot_history": {"2024": [{"version": 1}, {"version": 2}]}, "row_history": ["history/a"]}
    data_host.check_manifest_preserved(old, {**old, "kpi_files": {"2024": "x"}})
    for broken in ({**old, "snapshots": {"2024": {}}}, {**old, "row_history": []},
                   {**old, "snapshot_history": {"2024": [{"version": 2}]}},
                   {**old, "snapshots": {"2023": {}, "2024": {"version": 1}}},
                   {key: value for key, value in old.items() if key != "geography"}):
        with pytest.raises(ValueError, match="drops"):
            data_host.check_manifest_preserved(old, broken)

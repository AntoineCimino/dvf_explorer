"""End-to-end weekly refresh against an in-memory public host and source API."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys

import pytest

from src import data_host, main as cli
from src.datagouv import Publication
from src.geography import GeographyPublication
from src.sources import read_registry
from tests.test_pipeline import write_source

URL = "https://host.test"


class Host:
    """Serves the data-host protocol from memory and can fail on a chosen upload."""

    def __init__(self):
        self.objects, self.puts, self.fail_on, self.fail_download = {}, [], None, None

    @property
    def manifest(self):
        return json.loads(self.objects["manifest.json"])

    def upload(self, site_url, relative, source, token):
        if self.fail_on and self.fail_on in relative:
            raise RuntimeError("Upload failed with HTTP 403")
        self.puts.append(relative)
        self.objects[relative] = source.read_bytes()

    def md5(self, site_url, relative):
        body = self.objects.get(relative)
        return None if body is None else hashlib.md5(body).hexdigest()

    def download(self, site_url, relative, target):
        if self.fail_download and self.fail_download in relative:
            raise RuntimeError("Could not download published export")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(self.objects[relative])

    def read(self, site_url):
        return self.manifest if "manifest.json" in self.objects else None


@pytest.fixture
def world(monkeypatch, tmp_path):
    class World:
        host = Host()
        state = tmp_path / "state"
        prices = {2023: "100000,00", 2024: "200000,00"}
        stamps = {2023: "a", 2024: "a"}
        geography = []
        downloads = []

        def run(self, *options):
            self.host.puts.clear()
            self.downloads.clear()
            return cli.main(["weekly", "--site-url", URL, "--state-dir", str(self.state), *options])

        def receipt(self):
            return json.loads((self.state / "receipt.json").read_text())

        def publications(self, _api):
            return [Publication(f"valeursfoncieres-{year}.txt", str(year),
                                f"https://static.data.gouv.fr/{self.stamps[year]}/{year}.zip", str(year),
                                self.stamps[year], "", "", 100) for year in sorted(self.prices, reverse=True)]

        def download(self, publication, raw_dir):
            self.downloads.append(publication.millesime)
            raw_dir.mkdir(parents=True, exist_ok=True)
            target = raw_dir / publication.name
            write_source(target, self.prices[publication.millesime])
            target.write_text(target.read_text().replace("12/03/2024", f"12/03/{publication.millesime}"))
            return target

    current = World()
    monkeypatch.setenv("DVF_UPLOAD_TOKEN", "t")
    monkeypatch.setenv("DVF_EPHEMERAL_RAW", "1")
    monkeypatch.setattr(cli, "discover_publications", current.publications)
    monkeypatch.setattr(cli, "download_publication", current.download)
    monkeypatch.setattr(cli, "discover_geography_publications", lambda _api: current.geography or [
        GeographyPublication(2024, "2024", "g.csv.gz", "DVF 2024", "https://static.data.gouv.fr/g", "g", "a", "", "", 1)])
    monkeypatch.setattr(cli, "download_geography_publication", fake_geography)
    monkeypatch.setattr(cli, "read_manifest", current.host.read)
    monkeypatch.setattr(data_host, "read_manifest", current.host.read)
    monkeypatch.setattr(data_host, "_upload_one", current.host.upload)
    monkeypatch.setattr(data_host, "_remote_md5", current.host.md5)
    monkeypatch.setattr(data_host, "_download_object", current.host.download)
    return current


def fake_geography(publication, target):
    target.write_bytes(gzip.compress(("date_mutation,numero_disposition,code_departement,ancien_id_parcelle,id_parcelle,longitude,latitude\n"
                      f"2024-03-12,1,75,,75056000AB0123,2.3,48.8{publication.last_modified == 'b' and 1 or 2}\n").encode(), mtime=0))
    return hashlib.sha256(target.read_bytes()).hexdigest(), target.stat().st_size


def test_unchanged_week_downloads_and_uploads_nothing(world):
    assert world.run() == 0
    assert world.host.manifest["years"] == ["2023", "2024"]
    assert world.run() == 0
    assert (world.downloads, world.host.puts) == ([], [])
    receipt = world.receipt()
    assert (receipt["status"], receipt["error_code"]) == ("ok", None)
    assert receipt["counters"]["years_skipped"] == 2


def test_failed_upload_resumes_at_the_unpublished_year(world):
    world.host.fail_on = "details/2023/"
    assert world.run() == 1
    receipt = world.receipt()
    assert (receipt["status"], receipt["error_code"]) == ("error", "upload_failed")
    assert receipt["counters"]["years_published"] == 1
    assert world.host.manifest["years"] == ["2024"]
    already_sent = {path for path in world.host.puts if "2023" in path}

    world.host.fail_on = None
    assert world.run() == 0
    assert world.downloads == [2023]
    assert not already_sent & set(world.host.puts)
    assert not any(path.startswith(("details/2024", "sources/2024")) for path in world.host.puts)
    assert world.host.manifest["years"] == ["2023", "2024"]
    assert world.receipt()["status"] == "ok"


def test_new_version_after_state_loss_keeps_history_and_other_years(world):
    assert world.run("--prune-published") == 0
    before = world.host.manifest
    shutil.rmtree(world.state)
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    assert world.run("--prune-published") == 0
    after = world.host.manifest
    assert world.downloads == [2024]
    assert [entry["version"] for entry in after["snapshot_history"]["2024"]] == [1, 2]
    assert after["snapshots"]["2023"] == before["snapshots"]["2023"]
    assert after["geography"] == before["geography"]
    assert after["row_history"] == ["history/2024/versions=1-2.parquet"]
    assert world.receipt()["counters"]["rows_changed"] == 1
    assert {(row["millesime"], row["version"]) for row in read_registry(world.state / "source_files.csv")} == {
        ("2023", "1"), ("2024", "1"), ("2024", "2")}


def test_republished_identical_bytes_are_downloaded_only_once(world):
    assert world.run() == 0
    world.stamps[2024] = "b"
    assert world.run() == 0
    assert (world.downloads, world.host.puts) == ([2024], [])
    assert world.run() == 0
    assert world.downloads == []


def test_geography_change_restores_partitions_of_a_skipped_year(world):
    assert world.run("--prune-published") == 0
    assert not (world.state / "parquet").exists()
    world.geography = [GeographyPublication(2024, "2024", "g.csv.gz", "DVF 2024", "https://static.data.gouv.fr/g", "g",
                                            "b", "", "", 1)]
    assert world.run("--prune-published") == 0
    geography = world.host.manifest["geography"]["2024"]
    assert (geography["version"], geography["coverage"]["rows_with_coordinates"]) == (2, 1)
    assert world.receipt()["counters"]["geography_published"] == 1


def test_missing_public_manifest_never_replaces_a_known_history(world):
    assert world.run() == 0
    del world.host.objects["manifest.json"]
    assert world.run() == 1
    assert world.receipt()["error_code"] == "manifest_failed"
    assert world.host.puts == []


def test_disk_reserve_stops_before_download(world):
    assert world.run("--min-free-gib", "1000000") == 1
    assert world.receipt()["error_code"] == "disk_failed"
    assert world.downloads == []


def test_rehearsal_rebuilds_one_year_without_uploading(world):
    assert world.run() == 0
    assert world.run("--no-publish", "--force-year", "2023") == 0
    assert (world.downloads, world.host.puts) == ([2023], [])
    assert world.run("--force-year", "2023") == 1


def test_interruption_is_recorded_as_a_failure(world, monkeypatch):
    def interrupted(*_):
        raise KeyboardInterrupt
    monkeypatch.setattr(cli, "download_publication", interrupted)
    assert world.run() == 1
    assert world.receipt()["error_code"] == "interrupted"


def test_termination_signal_closes_the_receipt_before_unwinding(world, monkeypatch):
    seen = []

    def terminated(*_):
        try:
            os.kill(os.getpid(), signal.SIGTERM)
            signal.pause()
        finally:
            seen.append(world.receipt()["error_code"])
    monkeypatch.setattr(cli, "download_publication", terminated)
    assert world.run() == 1
    assert seen == ["interrupted"]


def test_interrupted_restore_never_becomes_a_partial_comparison(world):
    assert world.run("--prune-published") == 0
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    world.host.fail_download = "details/2024/"
    assert world.run("--prune-published") == 1
    assert not (world.state / "parquet/millesime=2024/version=1").exists()
    world.host.fail_download = None
    assert world.run("--prune-published") == 0
    counters = world.receipt()["counters"]
    assert (counters["rows_added"], counters["rows_changed"]) == (0, 1)


@pytest.mark.parametrize("state_lost", [False, True])
def test_unpublished_version_is_superseded_without_a_history_gap(world, state_lost):
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    world.host.fail_on = "history/2024/"
    assert world.run() == 1
    assert world.receipt()["counters"]["rows_changed"] == 0
    if state_lost:  # As on GitHub, where only the registry could survive.
        registry = (world.state / "source_files.csv").read_text()
        shutil.rmtree(world.state)
        world.state.mkdir()
        (world.state / "source_files.csv").write_text(registry)
    world.host.fail_on = None
    world.prices[2024], world.stamps[2024] = "300000,00", "c"
    assert world.run() == 0
    manifest = world.host.manifest
    assert manifest["snapshots"]["2024"]["version"] == 2
    assert manifest["row_history"] == ["history/2024/versions=1-2.parquet"]
    details = world.host.objects[manifest["snapshots"]["2024"]["details"]["75"]]
    copy = world.state / "published.parquet"
    copy.write_bytes(details)
    assert cli.duckdb.connect().execute("SELECT valeur_fonciere::INT FROM read_parquet(?)", [str(copy)]).fetchone() == (300000,)


def test_source_going_back_to_old_bytes_keeps_the_latest_public_version(world):
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "200000,00", "c"
    for downloads in ([2024], []):
        assert world.run() == 0
        assert (world.downloads, world.host.puts) == (downloads, [])
        assert (world.receipt()["status"], world.receipt()["counters"]["years_withdrawn"]) == ("alert", 1)
    assert world.host.manifest["snapshots"]["2024"]["version"] == 2


def test_full_year_file_wins_over_a_more_recent_half_year(world, monkeypatch):
    def two_files(api):
        full = world.publications(api)
        old = Publication("valeursfoncieres-2024-s1.txt", "2024", "https://static.data.gouv.fr/s1.zip", "s1", "z", "", "", 1)
        return [*full, old]
    monkeypatch.setattr(cli, "discover_publications", two_files)
    assert world.run() == 0
    assert sorted(world.downloads) == [2023, 2024]


def test_concurrent_writer_is_detected_before_the_manifest_upload(world, monkeypatch):
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    before = world.host.objects["manifest.json"]
    monkeypatch.setattr(cli, "read_manifest", lambda _url: {**world.host.manifest, "generated_at": "other"})
    assert world.run() == 1
    assert world.host.objects["manifest.json"] == before


def test_module_exit_code_reports_a_failed_run(tmp_path):
    result = subprocess.run(
        [sys.executable, "-m", "src.main", "weekly", "--site-url", URL, "--state-dir", str(tmp_path / "state"),
         "--force-year", "2024"], cwd=Path(cli.__file__).parents[1], capture_output=True, text=True, timeout=60)
    assert result.returncode == 1, result.stderr


def test_live_indicators_stay_unchanged_when_a_version_fails_to_upload(world):
    assert world.run() == 0
    before = dict(world.host.objects)
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    world.host.fail_on = "sources/2024/"
    assert world.run() == 1
    for path in ("kpis/2024.json.gz", "search/2024.json.gz", "manifest.json"):
        assert world.host.objects[path] == before[path]
    world.host.fail_on = None
    assert world.run() == 0
    assert world.host.objects["kpis/2024.json.gz"] != before["kpis/2024.json.gz"]
    assert world.host.puts[-1] == "manifest.json"


SHARED_LEDGER = Path(__file__).resolve().parents[3] / "devtools/dev_monitor/src/ledger.py"


def shared_ledger():
    import importlib.util
    spec = importlib.util.spec_from_file_location("shared_ledger", SHARED_LEDGER)
    module = importlib.util.module_from_spec(spec)
    sys.modules["shared_ledger"] = module
    spec.loader.exec_module(module)
    return module


def ledger_end(world):
    """The last end record of the run ledger, as {step id: (status, complete, failed, not attempted)}."""
    records = [json.loads(line) for line in (world.state / "runs.jsonl").read_text().splitlines()]
    end = [record for record in records if record["event"] == "end"][-1]
    assert end["job_id"] == "dvf-explorer-weekly-sync@dvf_explorer"
    assert [record["event"] for record in records if record["run_id"] == end["run_id"]] == ["start", "end"]
    if SHARED_LEDGER.is_file():  # the shared contract of the parent workspace, when developed inside it
        assert shared_ledger().result_problems(steps=end["steps"]) == [], end["steps"]
    steps = {}
    for step in end["steps"]:
        units = step.get("units")
        if units:
            counts = [units[key] for key in ("complete", "partial", "failed", "not_attempted")]
            assert sum(counts) == units["total"] and min(counts) >= 0, units
        steps[step["id"]] = (step["status"], *((units["complete"], units["failed"], units["not_attempted"]) if units else ()))
    return end, steps


def test_ledger_reports_each_step_in_yearly_files(world):
    assert world.run() == 0
    end, steps = ledger_end(world)
    assert (end["status"], end["exit_code"], end["message"]) == ("ok", 0, "New official sales data is published.")
    assert steps == {"collect": ("ok", 2, 0, 0), "store": ("ok", 2, 0, 0), "compare": ("ok", 2, 0, 0),
                     "publish": ("ok", 2, 0, 0), "locations": ("ok", 1, 0, 0)}
    assert world.run() == 0
    end, steps = ledger_end(world)
    assert end["message"] == "The published sales data is up to date."
    assert steps["publish"] == ("ok", 2, 0, 0)
    assert stat_mode(world.state / "runs.jsonl") == 0o644


def stat_mode(path):
    return path.stat().st_mode & 0o777


def test_ledger_names_the_step_that_stopped_and_what_it_blocked(world):
    world.host.fail_on = "details/2023/"  # 2024 is published first, then the upload of 2023 fails
    assert world.run() == 1
    end, steps = ledger_end(world)
    assert (end["status"], end["exit_code"], end["message"]) == ("error", 1, "A yearly file could not be published.")
    assert steps == {"collect": ("ok", 2, 0, 0), "store": ("ok", 2, 0, 0), "compare": ("ok", 2, 0, 0),
                     "publish": ("error", 1, 1, 0), "locations": ("skipped",)}

    world.host.fail_on = None
    assert world.run("--min-free-gib", "1000000") == 1  # stops before the download of 2023
    end, steps = ledger_end(world)
    assert steps == {"collect": ("error", 1, 1, 0), "store": ("skipped", 1, 0, 1), "compare": ("skipped", 1, 0, 1),
                     "publish": ("skipped", 1, 0, 1), "locations": ("skipped",)}
    assert end["steps"][1]["units"]["reasons"] == {"upstream_missing": 1}


def test_ledger_of_a_source_that_cannot_be_listed_has_no_counts(world, monkeypatch):
    def unreachable(_api):
        raise RuntimeError("HTTP 503 from https://example.invalid/private")
    monkeypatch.setattr(cli, "discover_publications", unreachable)
    assert world.run() == 1
    end, steps = ledger_end(world)
    assert steps == {"collect": ("error",), "store": ("skipped",), "compare": ("skipped",),
                     "publish": ("skipped",), "locations": ("skipped",)}
    assert "http" not in json.dumps(end).lower()


def test_ledger_alerts_and_single_end_on_termination(world, monkeypatch):
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "250000,00", "b"
    assert world.run() == 0
    world.prices[2024], world.stamps[2024] = "200000,00", "c"
    assert world.run() == 0
    end, steps = ledger_end(world)
    assert (end["status"], steps["collect"]) == ("alert", ("alert", 2, 0, 0))
    assert "older file" in end["message"]

    def terminated(*_):
        os.kill(os.getpid(), signal.SIGTERM)
        signal.pause()
    world.stamps[2024] = "d"
    monkeypatch.setattr(cli, "download_publication", terminated)
    assert world.run() == 1
    end, steps = ledger_end(world)
    assert (end["status"], steps["collect"][0], steps["store"][0]) == ("interrupted", "interrupted", "skipped")


def test_ledger_follows_the_shared_job_report_contract(world):
    """Checked against the validator of the parent workspace when this repository is developed inside it."""
    validator = Path(__file__).resolve().parents[3] / "devtools/dev_monitor/src/ledger.py"
    if not validator.is_file():
        pytest.skip("shared ledger validator not available")
    world.host.fail_on = "details/2023/"
    assert world.run() == 1
    world.host.fail_on = None
    assert world.run() == 0
    assert world.run("--no-publish", "--force-year", "2023") == 0
    _, steps = ledger_end(world)
    assert (steps["publish"], steps["locations"]) == (("skipped", 0, 0, 1), ("skipped",))
    result = subprocess.run([sys.executable, str(validator), "validate", str(world.state / "runs.jsonl")],
                            capture_output=True, text=True)
    assert (result.returncode, result.stdout.strip()) == (0, "valid"), result.stdout


@pytest.mark.parametrize("moment", ["always", "end"])
def test_unwritable_ledger_never_changes_the_run(world, monkeypatch, capsys, moment):
    from src import receipt as receipt_module
    ledger = world.state / "ledger-is-a-directory"
    if moment == "always":
        ledger.mkdir(parents=True)
    else:
        calls, real = [], os.fchmod

        def refuse_the_second(descriptor, mode):
            calls.append(mode)
            if len(calls) > 1:
                raise PermissionError("read-only")
            real(descriptor, mode)
        monkeypatch.setattr(receipt_module.os, "fchmod", refuse_the_second)
    assert world.run("--ledger", str(ledger)) == 0
    assert (world.receipt()["status"], world.receipt()["counters"]["years_published"]) == ("ok", 2)
    assert "Run ledger not written" in capsys.readouterr().err


def test_unwritable_ledger_keeps_the_interruption(world, monkeypatch):
    ledger = world.state / "ledger-is-a-directory"
    ledger.mkdir(parents=True)

    def terminated(*_):
        os.kill(os.getpid(), signal.SIGTERM)
        signal.pause()
    monkeypatch.setattr(cli, "download_publication", terminated)
    assert world.run("--ledger", str(ledger)) == 1
    assert (world.receipt()["status"], world.receipt()["error_code"]) == ("error", "interrupted")


def test_units_add_up_when_the_last_location_commit_fails(world):
    assert world.run() == 0
    world.geography = [GeographyPublication(2024, "2024", "g.csv.gz", "DVF 2024", "https://static.data.gouv.fr/g", "g",
                                            "c", "", "", 1)]  # same bytes, new source date: one final commit
    world.host.fail_on = "manifest.json"
    assert world.run() == 1
    end, steps = ledger_end(world)
    assert (end["status"], steps["locations"], steps["publish"]) == ("error", ("error", 1, 0, 0), ("ok", 2, 0, 0))


@pytest.mark.parametrize("options", [(), ("--no-publish", "--force-year", "2023")])
def test_units_add_up_when_stopped_while_tidying_up(world, monkeypatch, options):
    assert world.run() == 0
    real = shutil.rmtree

    def stopped_on_parquet(path, *args, **kwargs):
        if Path(path) == world.state / "parquet":
            os.kill(os.getpid(), signal.SIGTERM)
            signal.pause()
        real(path, *args, **kwargs)
    monkeypatch.setattr(cli.shutil, "rmtree", stopped_on_parquet)
    assert world.run("--prune-published", *options) == 1
    end, steps = ledger_end(world)
    assert end["status"] == "interrupted"
    assert steps["collect"] == ("ok", len(options) and 1 or 2, 0, 0)


def test_published_data_is_never_stale_whatever_the_age_of_the_official_file(world):
    fresh = {"as_of": "2026-06-16T08:00:00+00:00", "target_hours": 180, "quiet": True}
    world.stamps = {2023: "2026-06-15T08:00:00+00:00", 2024: "2026-06-16T08:00:00+00:00"}
    assert world.run() == 0
    end, _ = ledger_end(world)
    assert (end["steps"][0]["fresh"], end["steps"][0]["message"]) == (fresh, "2 yearly files updated and published.")
    assert world.run() == 0
    end, _ = ledger_end(world)
    assert (end["steps"][0]["fresh"], end["steps"][0]["message"]) == (fresh, "Nothing new at the source.")

    world.prices[2024], world.stamps[2024] = "250000,00", "2026-10-16T08:00:00+00:00"
    world.host.fail_on = "details/2024/"  # the source offers a newer file that this run fails to publish
    assert world.run() == 1
    end, _ = ledger_end(world)
    assert end["steps"][0]["fresh"] == {"as_of": "2026-10-16T08:00:00+00:00", "target_hours": 180}
    world.host.fail_on = None
    assert world.run() == 0
    end, _ = ledger_end(world)
    assert end["steps"][0]["fresh"]["quiet"] is True
    assert end["steps"][0]["message"] == "1 yearly file updated and published."


def test_failure_sentence_names_what_failed(world, monkeypatch):
    assert world.run() == 0
    world.stamps[2023] = "b"
    assert world.run("--min-free-gib", "1000000") == 1
    disk, _ = ledger_end(world)
    del world.host.objects["manifest.json"]
    assert world.run() == 1
    manifest, _ = ledger_end(world)

    def unreachable(_api):
        raise RuntimeError("HTTP 503")
    monkeypatch.setattr(cli, "discover_publications", unreachable)
    assert world.run() == 1
    source, _ = ledger_end(world)
    assert [end["message"] for end in (disk, manifest, source)] == [
        "There is not enough free disk space to process a yearly file.",
        "The list of what is already published could not be read.",
        "The official source could not be reached."]
    assert {end["steps"][0]["status"] for end in (disk, manifest, source)} == {"error"}

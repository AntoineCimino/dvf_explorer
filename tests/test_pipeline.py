import csv
from decimal import Decimal

import duckdb

from src.main import main
from src.exports import generate_year_exports
from src.parse import create_view


HEADERS = [
    "No disposition", "Date mutation", "Nature mutation", "Valeur fonciere",
    "Code departement", "Code commune", "Commune", "Prefixe de section",
    "Section", "No plan", "1er lot", "Surface Carrez du 1er lot",
    "Nombre de lots", "Code type local", "Type local", "Surface reelle bati",
    "Nombre pieces principales", "Code nature culture", "Nature culture",
    "Nature culture speciale", "Surface terrain",
]


def write_source(path, price):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream, delimiter="|")
        writer.writerow(HEADERS)
        writer.writerow([
            "1", "12/03/2024", "Vente", price, "75", "056", "Paris", "000",
            "AB", "0123", "lot-1", "45,25", "1", "2", "Appartement", "45",
            "2", "", "", "", "0",
        ])


def test_ingest_tracks_versions_and_preserves_history_without_private_paths(tmp_path):
    source = tmp_path / "valeursfoncieres-2024.txt"
    registry = tmp_path / "source_files.csv"
    parquet = tmp_path / "parquet"
    history = tmp_path / "row_history"
    write_source(source, "100000,00")
    args = [str(source), "--origin", "datagouv", "--registry", str(registry),
            "--parquet", str(parquet), "--history", str(history)]

    assert main(["ingest", *args]) == 0
    write_source(source, "125000,00")
    assert main(["ingest", *args]) == 0
    assert main(["ingest", *args]) == 0

    with registry.open(encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    assert [row["version"] for row in rows] == ["1", "2"]
    assert str(tmp_path) not in registry.read_text(encoding="utf-8")
    saved = duckdb.connect().execute(
        "SELECT status, json_extract_string(changes, '$.valeur_fonciere.old') "
        "FROM read_parquet(?)",
        [str(history / "millesime=2024/versions=1-2/row_history.parquet")],
    ).fetchone()
    assert saved == ("modified", "100000.00")
    view = create_view(parquet)
    assert view.execute("SELECT valeur_fonciere FROM dvf").fetchone() == (Decimal("125000.00"),)
    view.close()


def test_year_export_contract_contains_source_attribution_and_department_details(tmp_path):
    source = tmp_path / "valeursfoncieres-2024.txt"
    write_source(source, "100000,00")
    registry = tmp_path / "source_files.csv"
    parquet = tmp_path / "parquet"
    exports = tmp_path / "exports"
    assert main(["ingest", str(source), "--origin", "datagouv", "--registry", str(registry), "--parquet", str(parquet)]) == 0
    with registry.open(encoding="utf-8") as stream:
        row = next(csv.DictReader(stream))

    result = generate_year_exports(
        parquet, exports, year=2024, version=1,
        source_name=row["name"], source_sha256=row["sha256"],
    )

    import gzip
    import json
    manifest = json.loads((exports / "manifest.json").read_text(encoding="utf-8"))
    kpis = json.loads(gzip.decompress((exports / manifest["kpi_files"]["2024"]).read_bytes()))
    assert manifest["source"]["url"].startswith("https://www.data.gouv.fr/datasets/")
    assert manifest["snapshots"]["2024"]["version"] == 1
    assert kpis["national"][0]["transaction_count"] == 1
    detail_path = exports / manifest["departments"]["75"]["details"]["2024"]
    result_row = duckdb.connect().execute(
        "SELECT insee_code, no_plan, latitude, status FROM read_parquet(?)", [str(detail_path)],
    ).fetchone()
    assert result_row == ("75056", "0123", None, None)
    # Half of the weight of the file, for links older than the grouping of sales: the page works it out for them.
    columns = [row[0] for row in duckdb.connect().execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(detail_path)]).fetchall()]
    assert "mutation_key" not in columns
    assert result["files"][-1] == "manifest.json"


def _archive_args(tmp_path, source):
    return ["import-archive", str(source), "--registry", str(tmp_path / "source_files.csv"),
            "--raw-dir", str(tmp_path / "raw"), "--parquet", str(tmp_path / "parquet"),
            "--history", str(tmp_path / "history"), "--exports", str(tmp_path / "exports"), "--no-exports"]


def test_archive_import_keeps_the_full_year_and_leaves_originals_untouched(tmp_path, monkeypatch):
    monkeypatch.setenv("DVF_EPHEMERAL_RAW", "1")
    archive = tmp_path / "archive"
    archive.mkdir()
    write_source(archive / "valeursfoncieres-2024.txt", "100000,00")
    write_source(archive / "valeursfoncieres-2024-s2.txt", "200000,00")
    before = {path.name: path.read_bytes() for path in archive.iterdir()}

    assert main(_archive_args(tmp_path, archive)) == 0

    rows = list(csv.DictReader((tmp_path / "source_files.csv").open(encoding="utf-8")))
    assert [(row["name"], row["version"]) for row in rows] == [("valeursfoncieres-2024.txt", "1")]
    assert {path.name: path.read_bytes() for path in archive.iterdir()} == before


def test_archive_import_refuses_a_source_inside_the_raw_directory(tmp_path):
    import pytest

    raw = tmp_path / "raw"
    raw.mkdir()
    write_source(raw / "valeursfoncieres-2024.txt", "100000,00")

    with pytest.raises(ValueError, match="must not overlap"):
        main(_archive_args(tmp_path, raw))
    assert (raw / "valeursfoncieres-2024.txt").exists()


def test_rebuild_indicators_rewrites_only_the_indicator_files(tmp_path, monkeypatch):
    import json
    import shutil
    import src.main as cli

    source = tmp_path / "valeursfoncieres-2024.txt"
    write_source(source, "100000,00")
    parquet, exports = tmp_path / "parquet", tmp_path / "exports"
    cli.ingest_file(source, origin="kdrive", registry_path=tmp_path / "registry.csv",
                    parquet_root=parquet, history_root=tmp_path / "history")
    generate_year_exports(parquet, exports, year=2024, version=1,
                          source_name=source.name, source_sha256="0" * 64)
    published = json.loads((exports / "manifest.json").read_text(encoding="utf-8"))
    (exports / published["kpi_files"]["2024"]).unlink()
    host = tmp_path / "host"
    shutil.copytree(exports, host)
    sent = []
    monkeypatch.setattr(cli, "fetch_manifest", lambda url, root: json.loads(json.dumps(published)))
    monkeypatch.setattr(cli, "download_export", lambda url, relative, target: shutil.copyfile(host / relative, target))
    monkeypatch.setattr(cli, "_publish", lambda args, run, before, paths: sent.append((before, paths)))

    assert main(["rebuild-indicators", "--site-url", "https://example.invalid", "--exports", str(exports)]) == 0

    assert sent == [(published, ["kpis/2024.json.gz"])]
    rebuilt = json.loads((exports / "manifest.json").read_text(encoding="utf-8"))
    assert {key: value for key, value in rebuilt.items() if key != "generated_at"} == \
        {key: value for key, value in published.items() if key != "generated_at"}
    import gzip
    kpis = json.loads(gzip.decompress((exports / "kpis/2024.json.gz").read_bytes()))
    assert kpis["national"][0]["transaction_count"] == 1
    assert not list(exports.glob("dvf-indicators-*"))


def test_archive_completes_a_served_half_year_without_comparing(tmp_path, monkeypatch):
    import json
    import src.main as cli

    archive, exports = tmp_path / "archive", tmp_path / "exports"
    archive.mkdir()
    write_source(archive / "valeursfoncieres-2024.txt", "100000,00")
    exports.mkdir()
    published = {"years": ["2024"], "snapshots": {"2024": {
        "version": 1, "source_name": "ValeursFoncieres-2024-S2.txt", "source_sha256": "0" * 64, "details": {}}}}
    (exports / "manifest.json").write_text(json.dumps(published), encoding="utf-8")
    registry = tmp_path / "source_files.csv"
    half = tmp_path / "valeursfoncieres-2024-s2.txt"
    write_source(half, "200000,00")
    cli.register_source(half, registry, origin="datagouv")
    monkeypatch.setattr(cli, "fetch_manifest", lambda url, root: json.loads(json.dumps(published)))
    monkeypatch.setattr(cli, "drop_unpublished_versions", lambda *a: 0)
    monkeypatch.setattr(cli, "merge_published_versions", lambda *a: 0)
    monkeypatch.setattr(cli, "restore_snapshot_year", lambda *a, **k: (_ for _ in ()).throw(AssertionError("no restore")))
    monkeypatch.setattr(cli, "compare_snapshot_files", lambda *a, **k: (_ for _ in ()).throw(AssertionError("no comparison")))
    sent = []
    monkeypatch.setattr(cli, "_publish", lambda args, run, before, paths: sent.append(paths))

    arguments = [item for item in _archive_args(tmp_path, archive) if item != "--no-exports"]
    assert main([*arguments, "--site-url", "http://store.invalid"]) == 0

    manifest = json.loads((exports / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["snapshots"]["2024"]["version"] == 2
    assert manifest["snapshots"]["2024"]["source_name"] == "valeursfoncieres-2024.txt"
    assert "details/2024/version=2/75.parquet" in sent[0]
    assert not any(path.startswith("history/") for path in sent[0])

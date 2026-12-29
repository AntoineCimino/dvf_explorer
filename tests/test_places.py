"""The files that cover every year, and the rewriting of department files already published."""
import gzip
import json

import duckdb
import pytest

from src import main as cli
from src.exports import rewrite_sale_file
from src.parse import CANONICAL_COLUMNS
from src.places import collect_places
from tests.test_weekly import URL, world  # noqa: F401 (fixture)


def commune(label, insee, postcode, department="33"):
    return {"label": label, "kind": "commune", "insee_code": insee, "department": department, "code_postal": postcode, "section": None}


def section(name, insee, postcode, department="33"):
    return {"label": f"X · section {name}", "kind": "section", "insee_code": insee, "department": department, "code_postal": postcode, "section": name}


def test_a_commune_is_listed_once_under_its_last_name_with_every_section():
    assert collect_places([
        [commune("OLD NAME", "33063", "33000"), commune("GONE", "33001", "33100"), section("AB", "33063", "33000"), section("ZZ", "33063", "33300")],
        [commune("BORDEAUX", "33063", None), commune("BORDEAUX", "33063", "33000"), section("AB", "33063", "33800"),
         section("000BY", "33063", None), commune(None, "33999", "33999"), section("AA", "33999", "33999")],
    ]) == [
        # Every section of every year, under its last postcode; nothing for a commune without a name.
        {"insee_code": "33063", "label": "BORDEAUX", "department": "33", "code_postal": "33000",
         "sections": {"": ["000BY"], "33800": ["AB"], "33300": ["ZZ"]}},
        {"insee_code": "33001", "label": "GONE", "department": "33", "code_postal": "33100", "sections": {}},
    ]


def test_a_postcode_missing_this_year_is_the_one_of_the_year_before():
    [entry] = collect_places([[commune("A", "33001", "33100"), section("B", "33001", "33100")],
                              [commune("A", "33001", None), section("B", "33001", None)]])
    assert (entry["code_postal"], entry["sections"]) == ("33100", {"33100": ["B"]})


def read(host, relative):
    return json.loads(gzip.decompress(host.objects[relative]))


def test_each_published_year_renews_the_files_that_cover_every_year(world):  # noqa: F811
    assert world.run() == 0
    manifest = world.host.manifest
    assert manifest["places"] == "search/places.json.gz"
    assert manifest["trends"] == {"75": "kpis/departments/75.json.gz"}
    trend = read(world.host, "kpis/departments/75.json.gz")
    assert [(row["year"], row["median_price"]) for row in trend["communes"]] == [(2023, 100000), (2024, 200000)]
    assert [row["year"] for row in trend["national"]] == [2023, 2024]
    assert [item["insee_code"] for item in read(world.host, "search/places.json.gz")["communes"]] == ["75056"]
    # One year changes: the other one is taken from the host, its file is not written again.
    world.prices[2024], world.stamps[2024] = "300000,00", "b"
    assert world.run() == 0
    trend = read(world.host, "kpis/departments/75.json.gz")
    assert [(row["year"], row["median_price"]) for row in trend["communes"]] == [(2023, 100000), (2024, 300000)]
    assert "kpis/2023.json.gz" not in world.host.puts and "search/places.json.gz" not in world.host.puts
    assert world.host.puts[-1] == "manifest.json"
    assert world.run() == 0 and world.host.puts == []


def former_layout(path):
    """Turn a department file into the one published before: with its key, in another order."""
    connection = duckdb.connect()
    connection.execute("CREATE TABLE r AS SELECT *, 'k' AS mutation_key FROM read_parquet(?, hive_partitioning=false)", [str(path)])
    connection.execute("INSERT INTO r SELECT * REPLACE ('33063' AS insee_code) FROM r; INSERT INTO r SELECT * FROM r")
    connection.execute(f"COPY (SELECT * FROM r ORDER BY insee_code DESC) TO '{path}' (FORMAT PARQUET)")


def test_published_files_are_rewritten_with_the_same_rows_and_a_second_run_sends_nothing(world, tmp_path):  # noqa: F811
    assert world.run() == 0
    names = [name for name in world.host.objects if name.startswith("details/")]
    for name in names:
        local = tmp_path / "former.parquet"
        local.write_bytes(world.host.objects[name])
        former_layout(local)
        world.host.objects[name] = local.read_bytes()
    manifest = world.host.manifest
    for key in ("places", "trends"):
        del manifest[key]
    world.host.objects["manifest.json"] = json.dumps(manifest).encode()
    world.host.puts.clear()
    command = ["rebuild-site-files", "--site-url", URL, "--exports", str(tmp_path / "work")]
    assert cli.main([*command, "--no-publish"]) == 0
    assert world.host.puts == []
    assert cli.main(command) == 0
    assert set(names) <= set(world.host.puts) and world.host.puts[-1] == "manifest.json"
    after = world.host.manifest
    assert after["places"] and after["trends"] and after["snapshots"] == manifest["snapshots"]
    local.write_bytes(world.host.objects[names[0]])
    rows = duckdb.connect().execute("SELECT * FROM read_parquet(?, hive_partitioning=false)", [str(local)])
    assert [item[0] for item in rows.description] == [*CANONICAL_COLUMNS, "status", "flag", "latitude", "longitude"]
    position = [item[0] for item in rows.description].index("insee_code")
    assert [row[position] for row in rows.fetchall()] == ["33063", "33063", "75056", "75056"]
    world.host.puts.clear()
    assert cli.main(command) == 0
    assert world.host.puts == ["manifest.json"]


def test_a_rewritten_file_that_lost_a_row_is_never_kept(world, tmp_path, monkeypatch):  # noqa: F811
    import src.exports as exports

    assert world.run() == 0
    source, target = tmp_path / "source.parquet", tmp_path / "target.parquet"
    source.write_bytes(next(body for name, body in world.host.objects.items() if name.startswith("details/")))
    former_layout(source)
    whole = exports.sale_file_query
    monkeypatch.setattr(exports, "sale_file_query", lambda rows: f"SELECT DISTINCT * FROM ({whole(rows)})")
    with pytest.raises(ValueError, match="differ"):
        rewrite_sale_file(source, target)
    assert not target.exists()

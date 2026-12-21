import random

import duckdb

from src.diff import compare_snapshot_files, compare_versions, write_history_events
from src.parse import CANONICAL_COLUMNS


def row(price, plan, city="75056"):
    return {
        "date_mutation": "2024-01-02", "nature_mutation": "Vente",
        "valeur_fonciere": str(price), "insee_code": city, "no_disposition": "1",
        "code_departement": city[:2], "code_commune": city[2:],
        "prefixe_section": "000", "section": "AB", "no_plan": str(plan),
    }


def test_multiset_add_remove_modify_and_duplicates():
    old = [row(100, 1), row(100, 1), row(200, 2), row(300, 3)]
    new = [row(100, 1), row(150, 2), row(400, 4)]
    events, counts = compare_versions(old, new, previous_version=1, current_version=2)
    assert counts == {"added": 1, "removed": 2, "modified": 1, "unchanged": 1}
    assert sum(event["count"] for event in events if event["status"] == "unchanged") == 1
    changed = next(event for event in events if event["status"] == "modified")
    assert changed["changes"]["valeur_fonciere"] == {"old": "200", "new": "150"}


def test_window_expiration_is_not_a_retirement():
    events, counts = compare_versions(
        [row(100, 1)], [], previous_version=1, current_version=2, window_expired=True,
    )
    assert counts["removed"] == 1
    assert events[0]["flag"] == "hors_fenetre"


def test_history_is_persisted_as_versioned_parquet(tmp_path):
    events, _ = compare_versions(
        [row(100, 1)], [row(125, 1)], previous_version=1, current_version=2,
    )
    target = write_history_events(
        events, tmp_path, millesime=2024, previous_version=1, current_version=2,
    )
    assert target.exists()
    record = duckdb.connect().execute(
        "SELECT status, first_seen_version, last_seen_version, changes "
        "FROM read_parquet(?)", [str(target)],
    ).fetchone()
    assert record[:3] == ("modified", 1, 2)
    assert '"valeur_fonciere"' in str(record[3])


def test_file_comparison_matches_the_reference_on_duplicates_and_respelled_rows(tmp_path):
    """Cancelling identical stored rows in SQL must not change any count."""
    generator = random.Random(19)
    for case in range(4):
        old = [row(generator.choice([100, 200, 300]), generator.randint(1, 12), generator.choice(["75056", "13055"]))
               for _ in range(120)]
        new = [dict(item) for item in old if generator.random() > 0.15]
        for item in generator.sample(new, 25):
            item["valeur_fonciere"] = generator.choice(["100", "250"])
        for item in generator.sample(new, 25):
            item["nature_mutation"] = " VENTE "  # Same normalized row, stored differently.
        new += [row(500, generator.randint(1, 20)) for _ in range(10)]
        new += [dict(new[0]) for _ in range(3)]
        roots = []
        for name, rows in (("old", old), ("new", new)):
            root = tmp_path / f"{case}-{name}"
            (root / "dept=all").mkdir(parents=True)
            connection = duckdb.connect()
            connection.execute("CREATE TABLE t (" + ", ".join(f'"{column}" VARCHAR' for column in CANONICAL_COLUMNS) + ")")
            connection.executemany(f"INSERT INTO t VALUES ({', '.join('?' * len(CANONICAL_COLUMNS))})",
                                   [[item.get(column) for column in CANONICAL_COLUMNS] for item in rows])
            connection.execute(f"COPY t TO '{root / 'dept=all' / 'part-00000.parquet'}' (FORMAT PARQUET)")
            roots.append(root)
        _, expected = compare_versions(old, new, previous_version=1, current_version=2)
        target = tmp_path / f"{case}.parquet"
        assert compare_snapshot_files(*roots, target, previous_version=1, current_version=2) == expected
        assert duckdb.connect().execute("SELECT count(*) FROM read_parquet(?)", [str(target)]).fetchone()[0] == (
            expected["added"] + expected["removed"] + expected["modified"])

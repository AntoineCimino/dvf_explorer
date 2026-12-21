import gzip
import json

import duckdb

from src.exports import write_indicators


COLUMNS = (
    "date_mutation, nature_mutation, valeur_fonciere, insee_code, code_departement, commune, code_postal, "
    "prefixe_section, section, no_plan, type_local, surface_reelle_bati, nombre_pieces_principales, "
    "no_voie, btq, voie, lot_1, lot_2, lot_3, lot_4, lot_5, nature_culture, nature_culture_speciale, surface_terrain"
)


def row(price, local, surface, plan, *, voie="RUE A", culture=None, land=None, commune="33063"):
    return (
        "2024-03-12", "Vente", price, commune, commune[:2], "BORDEAUX" if commune == "33063" else "PARIS", "33000",
        "000", "AB", plan, local, surface, None, "1", None, voie, None, None, None, None, None,
        culture, None, land,
    )


def test_indicators_count_each_sale_of_a_day_and_price_single_buildings_only(tmp_path):
    rows = [
        # Sale 1: one flat and its cellar, 200,000 € for 50 m².
        row(200000.0, "Appartement", 50.0, "1"),
        row(200000.0, "Dépendance", None, "1"),
        # Sale 2: one house repeated on two land uses, 300,000 € for 100 m².
        row(300000.0, "Maison", 100.0, "2", culture="S", land=400.0),
        row(300000.0, "Maison", 100.0, "2", culture="J", land=200.0),
        # Sale 3: two flats, no price per square metre.
        row(500000.0, "Appartement", 40.0, "3"),
        row(500000.0, "Appartement", 60.0, "3"),
        # Sales 4 and 5: no price, two addresses on the same day.
        row(None, None, None, "4", voie="RUE B"),
        row(None, None, None, "5", voie="RUE C"),
        # Sale 6: no price, one parcel listed twice at the same address.
        row(None, None, None, "6", voie="RUE D", culture="S", land=10.0),
        row(None, None, None, "6", voie="RUE D", culture="J", land=20.0),
        # Not a sale of any commune: no department.
        row(90000.0, "Maison", 90.0, "7", commune="0"),
        # Another commune.
        row(150000.0, "Appartement", 15.0, "9", commune="75056"),
    ]
    connection = duckdb.connect()
    placeholders = ", ".join(["?"] * len(rows[0]))
    connection.execute(f"CREATE TABLE source ({', '.join(f'{name.strip()} VARCHAR' for name in COLUMNS.split(','))})")
    connection.executemany(f"INSERT INTO source VALUES ({placeholders})", [[None if v is None else str(v) for v in r] for r in rows])
    view = f"""(SELECT * REPLACE (CAST(date_mutation AS DATE) AS date_mutation,
        CAST(valeur_fonciere AS DECIMAL(18, 2)) AS valeur_fonciere,
        CAST(surface_reelle_bati AS DECIMAL(12, 2)) AS surface_reelle_bati,
        CAST(surface_terrain AS DECIMAL(12, 2)) AS surface_terrain,
        CASE WHEN insee_code = '0' THEN NULL ELSE code_departement END AS code_departement) FROM source)"""

    relative = write_indicators(connection, view, tmp_path, year=2024)

    kpis = json.loads(gzip.decompress((tmp_path / relative).read_bytes()))
    bordeaux = next(item for item in kpis["communes"] if item["insee_code"] == "33063")
    assert bordeaux["transaction_count"] == 6
    assert bordeaux["price_per_m2_count"] == 2
    assert bordeaux["median_price_per_m2"] == 3500
    assert bordeaux["median_price"] == 300000
    assert kpis["national"][0]["transaction_count"] == 7
    assert kpis["national"][0]["price_per_m2_count"] == 3
    assert [item["insee_code"] for item in kpis["departments"]] == ["33", "75"]
    assert all(item["year"] == 2024 for item in kpis["national"] + kpis["departments"] + kpis["communes"])

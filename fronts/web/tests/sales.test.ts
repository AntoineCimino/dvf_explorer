import assert from "node:assert/strict";
import test from "node:test";
import { COLUMNS, defaultColumns, fieldText, parseColumns } from "../src/columns.ts";
import { SALE_FIELD_LABELS, address, buildSale, currentValue, groupSales, pagePins, pinOfSale, placeName, saleKind, toPins, type Row } from "../src/sales.ts";

const base: Row = {
  date_mutation: "2024-03-01", nature_mutation: "Vente", valeur_fonciere: 300000, no_voie: "5", btq: "B", type_voie: "AV",
  voie: "DU GENERAL LECLERC", code_postal: "1600", commune: "TREVOUX", insee_code: "01427", section: "CL", no_plan: "45",
  surface_reelle_bati: 0, nombre_pieces_principales: 0, surface_terrain: null, lot_1: null, carrez_1: null,
};
const flat = { ...base, type_local: "Appartement", surface_reelle_bati: 60, nombre_pieces_principales: 3, lot_1: "12", carrez_1: "58,40", lot_2: "4" };
const cellar = { ...base, type_local: "Dépendance", lot_1: "12", carrez_1: "58,40", lot_2: "4" };
const house = { ...base, type_local: "Maison", surface_reelle_bati: 90, nombre_pieces_principales: 4 };

test("addresses are readable and postcodes keep their leading zero", () => {
  assert.equal(address(base), "5 B avenue du General Leclerc, 01600 Trevoux");
  assert.equal(address({ ...base, btq: null, type_voie: "GR", voie: "GRANDE RUE" }), "5 Grande Rue, 01600 Trevoux");
  assert.equal(address({ ...base, no_voie: null, btq: null, type_voie: null, voie: "LA CROYERE" }), "La Croyere, 01600 Trevoux");
  assert.equal(address({ no_voie: "1", type_voie: "RUE", voie: "DE L UNIVERSITE", code_postal: "75007", commune: "PARIS 07" }), "1 rue de l’Universite, 75007 Paris 7e");
  assert.equal(address({ voie: "L HERMITAGE D EN HAUT" }), "L’Hermitage d’en Haut");
  assert.equal(address({}), "");
});

test("a flat with its cellar and parking is one sale with one price per square metre", () => {
  const sale = buildSale("k", [cellar, cellar, flat]);
  assert.equal(sale.label, "Appartement + 2 dépendances");
  assert.equal(sale.pricePerM2, 5000);
  assert.equal(sale.rooms, 3);
  assert.equal(sale.carrez, 58.4, "the same lot on several rows counts once");
});

test("a house repeated for each land use is counted once, and its land is added up", () => {
  const sale = buildSale("k", [
    { ...house, nature_culture: "S", surface_terrain: 500 }, { ...house, nature_culture: "J", surface_terrain: 1200 },
    { ...cellar, lot_1: null, carrez_1: null, lot_2: null, nature_culture: "S", surface_terrain: 500 },
    { ...cellar, lot_1: null, carrez_1: null, lot_2: null, nature_culture: "J", surface_terrain: 1200 },
  ]);
  assert.equal(sale.label, "Maison + dépendance");
  assert.equal(sale.surface, 90);
  assert.equal(sale.land, 1700);
});

test("two identical houses on the same land are two houses, without a price per square metre", () => {
  const row = { ...house, nature_culture: "S", surface_terrain: 500 };
  const sale = buildSale("k", [row, row]);
  assert.equal(sale.label, "2 maisons");
  assert.equal(sale.surface, 180);
  assert.equal(sale.pricePerM2, null);
});

test("land only, and unknown price", () => {
  const sale = buildSale("k", [{ ...base, valeur_fonciere: null, nature_culture: "VI", surface_terrain: 800 }]);
  assert.equal(sale.label, "Terrain (vigne)");
  assert.equal(sale.price, null);
  assert.equal(sale.pricePerM2, null);
});

test("sales keep the order of the page", () => {
  const rows = [{ ...flat, sale_key: "a" }, { ...house, sale_key: "b" }, { ...cellar, sale_key: "a" }];
  assert.deepEqual(groupSales(rows, ["b", "a", "missing"]).map((sale) => [sale.key, sale.rows.length]), [["b", 1], ["a", 2]]);
});

test("every published field can be shown, once", () => {
  const ids = COLUMNS.map((column) => column.id);
  assert.equal(new Set(ids).size, ids.length);
  // Shown as one full address column, and also separately.
  for (const [key] of SALE_FIELD_LABELS) assert.ok(ids.includes(key), key);
  const sale = buildSale("k", [flat, cellar]);
  for (const column of COLUMNS) assert.equal(typeof column.value(sale), "string", column.id);
});

test("columns from a link are checked", () => {
  assert.deepEqual(parseColumns("lot_1,unknown,address"), ["address", "lot_1"]);
  assert.equal(parseColumns("<script>"), null);
  assert.equal(parseColumns(null), null);
  assert.ok(defaultColumns({ localType: "Maison", minLand: "", maxLand: "" }).includes("surface_terrain"));
  assert.ok(defaultColumns({ localType: "", minLand: "", maxLand: "" }).includes("address"));
});

test("published values and links shared earlier", () => {
  assert.equal(fieldText("carrez_1", "12,90"), "12,9 m²");
  assert.equal(fieldText("lot_1", " "), null);
  assert.equal(currentValue("Local industriel, commercial ou assimilé"), "Local industriel. commercial ou assimilé");
  assert.equal(currentValue("Maison"), "Maison");
});

test("each sale has one property type on the page", () => {
  assert.equal(saleKind(buildSale("k", [flat, cellar])), "flat");
  assert.equal(saleKind(buildSale("k", [house])), "house");
  assert.equal(saleKind(buildSale("k", [{ ...base, type_local: "Local industriel. commercial ou assimilé", surface_reelle_bati: 80 }])), "premises");
  assert.equal(saleKind(buildSale("k", [{ ...base, nature_culture: "VI", surface_terrain: 800 }])), "land");
  assert.equal(saleKind(buildSale("k", [cellar])), "other", "outbuildings alone");
  assert.equal(saleKind(buildSale("k", [flat, house])), "other", "several types");
  assert.equal(saleKind(buildSale("k", [{ ...base, nature_mutation: "Vente en l'état futur d'achèvement" }])), "other", "type not published");
});

test("places of the published list are written as they are read", () => {
  assert.equal(placeName("BORDEAUX"), "Bordeaux");
  assert.equal(placeName("BORDEAUX · section BY"), "Bordeaux, section BY");
  assert.equal(placeName("PARIS 01"), "Paris 1er");
  assert.equal(placeName("AIRE-SUR-L'ADOUR"), "Aire-sur-l’Adour");
  assert.equal(placeName("AIGUILLON-SUR-MER (L')"), "L’Aiguillon-sur-Mer");
  assert.equal(placeName("HAVRE (LE)"), "Le Havre");
  assert.equal(placeName("SABLES-D'OLONNE (LES)"), "Les Sables-d’Olonne");
  assert.equal(placeName("66 Cours de l'Argonne 33000 Bordeaux"), "66 Cours de l’Argonne, 33000 Bordeaux", "an address keeps the words of the address service, with the typography of the site");
  assert.equal(placeName("Rue Sainte-Catherine, 33000 Bordeaux"), "Rue Sainte-Catherine, 33000 Bordeaux", "a comma is not added twice");
  assert.equal(placeName("Saint-Émilion"), "Saint-Émilion");
});

const placed = (row: Row, parcel: string, latitude: number | null = 45.94) => ({ ...row, parcel_key: parcel, latitude, longitude: latitude === null ? null : 4.77 });

test("the pin of a sale is on one of its parcels: a building first, then the smallest key", () => {
  const land = { ...base, nature_culture: "J", surface_terrain: 300 };
  const sale = buildSale("k", [placed(land, "014270000A0001", 45.1), placed(cellar, "014270000A0002", 45.2), placed(house, "014270000A0004", 45.4), placed(flat, "014270000A0003", 45.3)]);
  assert.deepEqual([sale.parcelKey, sale.latitude, sale.longitude], ["014270000A0003", 45.3, 4.77]);
  // An outbuilding is not a building: without one, the smallest key, whatever the order of the rows.
  assert.equal(buildSale("k", [placed(cellar, "014270000B0002"), placed(land, "014270000A0010")]).parcelKey, "014270000A0010");
  // Capital letters come before small ones, as in the query engine, whatever the language of the device.
  assert.equal(buildSale("k", [placed(land, "01427000aa0001"), placed(land, "01427000ZZ0001")]).parcelKey, "01427000ZZ0001");
  // A parcel without a position cannot hold the pin, even the one of the building.
  assert.equal(buildSale("k", [placed(house, "014270000A0001", null), placed(land, "014270000A0002")]).parcelKey, "014270000A0002");
});

test("a sale without a position, or read without positions, has no pin", () => {
  const unplaced = buildSale("k", [placed(house, "014270000A0001", null)]);
  assert.deepEqual([unplaced.parcelKey, unplaced.latitude, pinOfSale(unplaced)], [null, null, null]);
  assert.equal(buildSale("k", [house]).parcelKey, null);
  assert.equal(pinOfSale(buildSale("k", [{ ...house, latitude: 45.94, longitude: 4.77 }])), null, "no parcel named: nothing to group the pin on");
});

test("the pin of a sale carries what the map shows and what opens it", () => {
  const sale = buildSale("k", [placed(house, "014270000A0001")]);
  assert.deepEqual(pinOfSale(sale), { parcel: "014270000A0001", latitude: 45.94, longitude: 4.77, sales: 1, kind: "house", price: 300000, day: "2024-03-01",
    sale: { sale_key: "k", insee_code: "01427", day: "2024-03-01" } });
});

test("the sales of a page on the same parcel share one pin, which opens the most recent", () => {
  const on = (key: string, row: Row, parcel: string, day: string) => buildSale(key, [placed({ ...row, date_mutation: day }, parcel)]);
  const pins = pagePins([on("a", flat, "014270000A0001", "2023-05-10"), on("b", flat, "014270000A0001", "2025-01-15"), on("c", house, "014270000A0002", "2024-03-01"),
    on("d", flat, "014270000A0002", "2024-03-01"), buildSale("e", [house])]);
  assert.deepEqual(pins.map((pin) => [pin.parcel, pin.sales, pin.kind, pin.sale.sale_key, pin.day]), [
    ["014270000A0001", 2, "flat", "b", "2025-01-15"],
    ["014270000A0002", 2, "other", "d", "2024-03-01"], // The same day: the greater key, as in the query.
  ]);
});

test("the lines of the pins query become pins, whatever the way the engine writes numbers", () => {
  assert.deepEqual(toPins([]), { pins: [], parcels: 0, located: 0 });
  const line = { parcel_key: "014270000A0001", latitude: 45.94, longitude: 4.77, sales: 2n, kind: "flat", sale_key: "k", insee_code: "01427", day: "2025-01-15", price: 200000, parcels: 4n, located: 7n };
  assert.deepEqual(toPins([line, { ...line, parcel_key: "014270000A0002", sales: 1n, price: null }]), {
    pins: [
      { parcel: "014270000A0001", latitude: 45.94, longitude: 4.77, sales: 2, kind: "flat", price: 200000, day: "2025-01-15", sale: { sale_key: "k", insee_code: "01427", day: "2025-01-15" } },
      { parcel: "014270000A0002", latitude: 45.94, longitude: 4.77, sales: 1, kind: "flat", price: null, day: "2025-01-15", sale: { sale_key: "k", insee_code: "01427", day: "2025-01-15" } },
    ],
    parcels: 4, located: 7,
  });
});

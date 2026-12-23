import assert from "node:assert/strict";
import test from "node:test";
import { COLUMNS, defaultColumns, fieldText, parseColumns } from "../src/columns.ts";
import { SALE_FIELD_LABELS, address, buildSale, currentValue, groupSales, placeName, saleKind, type Row } from "../src/sales.ts";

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

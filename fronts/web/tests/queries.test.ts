import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { addressCondition } from "../src/filters.ts";
import {
  SALE_FIELD_LABELS, SORTS, figuresSql, groupSales, metresBetween, nearCondition, nearParcelsSql, pageRowsSql, pageSql, rowsSql, saleKind, toFigures,
  type Conditions, type Kind, type PageKey, type Row, type Sale, type SortColumn,
} from "../src/sales.ts";

// The same engine as the page, run on a small table.
const require = createRequire(import.meta.url);
const duckdb = require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs");
const wasm = require.resolve("@duckdb/duckdb-wasm/dist/duckdb-eh.wasm");
const database = await duckdb.createDuckDB({ mvp: { mainModule: wasm }, eh: { mainModule: wasm } }, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
await database.instantiate(() => {});
database.open({ query: { castDecimalToDouble: true } });
const connection = database.connect();

const TYPES: Record<string, string> = {
  date_mutation: "DATE", valeur_fonciere: "DECIMAL(18,2)", surface_reelle_bati: "DECIMAL(12,2)", surface_terrain: "DECIMAL(14,2)",
  nombre_pieces_principales: "INTEGER", nombre_lots: "INTEGER", latitude: "DOUBLE", longitude: "DOUBLE",
};
const FIELDS = [...SALE_FIELD_LABELS.map(([key]) => key as string), "mutation_key", "latitude", "longitude"];
const base: Row = { date_mutation: "2024-03-01", nature_mutation: "Vente", insee_code: "01427", commune: "TREVOUX", code_departement: "01", no_disposition: "000001", section: "A", no_plan: "1", voie: "DE L'EGLISE" };
const flat = { type_local: "Appartement", surface_reelle_bati: 200, nombre_pieces_principales: 5, lot_1: "1" };
const cellar = { type_local: "Dépendance", surface_reelle_bati: 0, nombre_pieces_principales: 0 };
const house = { type_local: "Maison", surface_reelle_bati: 90, nombre_pieces_principales: 4 };
const table = [
  { valeur_fonciere: 400000, ...flat }, { valeur_fonciere: 400000, ...cellar },                                  // flat and parking
  { valeur_fonciere: 180000, ...house, nature_culture: "S", surface_terrain: 400 }, { valeur_fonciere: 180000, ...house, nature_culture: "J", surface_terrain: 400 },
  { valeur_fonciere: 500000, ...house, nature_culture: "S", surface_terrain: 700 }, { valeur_fonciere: 500000, ...house, nature_culture: "S", surface_terrain: 700 },
  { valeur_fonciere: 9000, nature_culture: "T", surface_terrain: 50 }, { valeur_fonciere: 9000, no_plan: "2", nature_culture: "T", surface_terrain: 5000 },
  { valeur_fonciere: null, no_voie: "1", ...cellar }, { valeur_fonciere: null, no_voie: "2", ...cellar },         // no price: two addresses, two sales
  { valeur_fonciere: 0, ...house, surface_reelle_bati: 70 },
].map((row) => ({ ...base, ...row }) as Row);
const literal = (key: string, value: unknown) => value == null ? `CAST(NULL AS ${TYPES[key] ?? "VARCHAR"})`
  : `CAST('${String(value).replaceAll("'", "''")}' AS ${TYPES[key] ?? "VARCHAR"})`;
const create = (name: string, rows: Row[]) => connection.query(
  `CREATE TABLE ${name} AS ${rows.map((row) => `SELECT ${FIELDS.map((key) => `${literal(key, row[key])} AS ${key}`).join(", ")}`).join(" UNION ALL ")}`);
create("sales", table);

const run = <T>(sql: string) => connection.query(sql).toArray().map((row: { toJSON: () => T }) => row.toJSON()) as T[];
const conditions = (part: Partial<Conditions> = {}): Conditions => ({ sale: [], row: [], totals: [], ...part });
function page(part: Partial<Conditions>, column: SortColumn = "valeur_fonciere", direction: "ASC" | "DESC" = "ASC", limit?: number, offset = 0) {
  const keys = run<PageKey>(pageSql("sales", conditions(part), { column, direction }, limit, offset));
  if (!keys.length) return { keys, sales: [] as Sale[] };
  const rows = run<Row>(pageRowsSql("sales", "", conditions(part), keys).replace(/sha256\(to_json\(.*?\)\)\)/s, "mutation_key"));
  return { keys, sales: groupSales(rows, keys.map((key) => key.sale_key)) };
}
const prices = (part: Partial<Conditions>) => page(part).sales.map((sale) => sale.price);

test("rows become sales, and unpriced rows are not merged", () => {
  const { keys, sales } = page({});
  assert.equal(Number(keys[0].total), 7);
  assert.deepEqual(sales.map((sale) => sale.price), [0, 9000, 180000, 400000, 500000, null, null]);
});

test("each order matches the values shown", () => {
  const shown: Partial<Record<SortColumn, (sale: Sale) => number | null>> = {
    surface_reelle_bati: (sale) => sale.surface, nombre_pieces_principales: (sale) => sale.rooms,
    surface_terrain: (sale) => sale.land, valeur_fonciere: (sale) => sale.price, price_per_m2: (sale) => sale.pricePerM2,
  };
  for (const column of SORTS) for (const direction of ["ASC", "DESC"] as const) {
    const { sales } = page({}, column, direction);
    assert.equal(sales.length, 7, column);
    const value = shown[column];
    if (!value) continue;
    const values = sales.map(value);
    const known = values.filter((item) => item !== null).sort((left, right) => direction === "ASC" ? left - right : right - left);
    assert.deepEqual(values, [...known, ...values.filter((item) => item === null)], `${column} ${direction}`);
  }
});

test("surface limits apply to the totals shown, not to a cellar or a single plot", () => {
  assert.deepEqual(prices({ totals: ["built <= 100"] }), [0, 180000]);
  assert.deepEqual(prices({ totals: ["land <= 100"] }), []);
  assert.deepEqual(prices({ totals: ["land >= 500"] }), [9000, 180000, 500000]);
});

test("a filter on one property returns the whole sale", () => {
  const { sales } = page({ row: ["type_local = 'Dépendance'"], sale: ["valeur_fonciere > 0"] });
  assert.deepEqual(sales.map((sale) => sale.label), ["Appartement + dépendance"]);
});

test("pages, a page past the end, and the export of every row", () => {
  assert.equal(page({}, "date_mutation", "DESC", 3, 3).keys.length, 3);
  assert.equal(page({}, "date_mutation", "DESC", 3, 9).keys.length, 0);
  const all = pageSql("sales", conditions(), { column: "date_mutation", direction: "DESC" });
  assert.equal(run(rowsSql("sales", "", conditions(), all, false)).length, table.length);
});

// A small market: five flats, two houses, a shop, an exchange, and a sale of two flats.
const sold = (price: number, surface: number, more: Row = {}): Row => ({ ...base, valeur_fonciere: price, type_local: "Appartement", surface_reelle_bati: surface, nombre_pieces_principales: 2, ...more });
const market = [
  sold(100000, 50), sold(150000, 50), sold(200000, 50), sold(240000, 40), sold(90000, 30), { ...base, valeur_fonciere: 90000, ...cellar },
  sold(300000, 100, { type_local: "Maison" }), sold(450000, 90, { type_local: "Maison" }),
  sold(120000, 60, { type_local: "Local industriel. commercial ou assimilé" }),
  sold(10000, 50, { nature_mutation: "Echange" }),
  sold(700000, 60, { lot_1: "1" }), sold(700000, 60, { lot_1: "2" }),
];
create("market", market);
connection.query(`CREATE TABLE geo AS SELECT * FROM (VALUES ('014270000A0001', 45.94, 4.77), ('014270000A0002', 45.9427, 4.77), ('014270000A0003', 46.0, 4.77)) AS t(parcel_key, latitude, longitude)`);

const quantile = (values: number[], at: number) => {
  const sorted = [...values].sort((left, right) => left - right);
  const index = (sorted.length - 1) * at;
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (index - low);
};

test("figures of a selection follow the rules of the list, per property type", () => {
  const all = pageSql("market", conditions(), { column: "date_mutation", direction: "DESC" });
  const rows = run<Row>(rowsSql("market", "", conditions(), all, false));
  const keys = [...new Set(rows.map((row) => String(row.sale_key)))];
  const listed = groupSales(rows, keys);
  assert.equal(listed.length, 10);
  const expected = (kept: (sale: Sale) => boolean) => {
    const byKind = new Map<Kind, number[]>();
    for (const sale of listed) if (sale.pricePerM2 !== null && kept(sale)) byKind.set(saleKind(sale), [...(byKind.get(saleKind(sale)) ?? []), sale.pricePerM2]);
    return [...byKind].map(([kind, values]) => ({ kind, used: values.length, median: quantile(values, 0.5), low: quantile(values, 0.25), high: quantile(values, 0.75) }))
      .sort((left, right) => right.used - left.used);
  };
  const figures = toFigures(run<Row>(figuresSql("market", conditions(), true)));
  assert.deepEqual(figures, expected((sale) => sale.nature !== "Echange"));
  assert.deepEqual(figures, [
    { kind: "flat", used: 5, median: 3000, low: 3000, high: 4000 },
    { kind: "house", used: 2, median: 4000, low: 3500, high: 4500 },
    { kind: "premises", used: 1, median: 2000, low: 2000, high: 2000 },
  ]);
  // With a chosen nature, nothing is left out.
  assert.deepEqual(toFigures(run<Row>(figuresSql("market", conditions(), false))), expected(() => true));
  assert.equal(toFigures(run<Row>(figuresSql("market", conditions(), false)))[0].used, 6);
  // Filters apply to the figures as they do to the list.
  assert.deepEqual(toFigures(run<Row>(figuresSql("market", conditions({ totals: ["built <= 45"] }), true))), [{ kind: "flat", used: 2, median: 4500, low: 3750, high: 5250 }]);
  assert.deepEqual(toFigures(run<Row>(figuresSql("market", conditions({ row: ["type_local = 'Maison'"] }), true))).map((line) => line.kind), ["house"]);
  assert.deepEqual(toFigures(run<Row>(figuresSql("market", conditions({ sale: ["valeur_fonciere > 9000000"] }), true))), []);
});

test("an address finds its street whatever the accents and the street type", () => {
  assert.deepEqual(prices({ row: [addressCondition("1 rue de l'Église")] }), [null]);
  assert.equal(prices({ row: [addressCondition("église")] }).length, 7);
  assert.deepEqual(prices({ row: [addressCondition("3 rue de l'Église")] }), []);
  assert.deepEqual(prices({ row: [addressCondition("rue des Lilas")] }), []);
});

test("sales around a point: parcels within the distance, and the whole sale of each", () => {
  const near = (metres: number) => run<{ parcel_key: string }>(nearParcelsSql("geo", 45.94, 4.77, metres)).map((row) => row.parcel_key).sort();
  assert.deepEqual(near(150), ["014270000A0001"]);
  assert.deepEqual(near(400), ["014270000A0001", "014270000A0002"]);
  assert.deepEqual(near(1), ["014270000A0001"]);
  assert.ok(Math.abs(metresBetween([45.94, 4.77], [45.9427, 4.77]) - 300) < 2);
  // The second parcel belongs to the land sale, which is shown with both its parcels.
  const { sales } = page({ row: [nearCondition(["014270000A0002"])] });
  assert.deepEqual(sales.map((sale) => [sale.price, sale.rows.length]), [[9000, 2]]);
  assert.deepEqual(prices({ row: [nearCondition([])] }), []);
  assert.equal(page({ row: [nearCondition(near(150))] }).sales.length, 7);
});

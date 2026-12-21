import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { SALE_FIELD_LABELS, SORTS, groupSales, pageRowsSql, pageSql, rowsSql, type Conditions, type PageKey, type Row, type Sale, type SortColumn } from "../src/sales.ts";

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
connection.query(`CREATE TABLE sales AS ${table.map((row) => `SELECT ${FIELDS.map((key) => `${literal(key, row[key])} AS ${key}`).join(", ")}`).join(" UNION ALL ")}`);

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

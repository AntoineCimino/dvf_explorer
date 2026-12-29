import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { addressCondition, atAddressCondition, buildConditions, EMPTY_FILTERS } from "../src/filters.ts";
import { lotsOn, mainParcel, priceChanges, sameProperty } from "../src/history.ts";
import {
  HISTORY_SALES, MAP_PINS, MUTATION_KEY_SQL, SALE_FIELD_LABELS, SORTS, addressSalesSql, figuresSql, groupSales, linkedSaleSql, metresBetween, nearCommunes, nearCondition, nearParcelsSql, pagePins, pageRowsSql,
  pageSql, parcelKey, parcelSalesSql, pinsSql, positionsSql, rowsSql, saleKind, toFigures, toPins, toYearly, yearlyFiguresSql, type Conditions, type Kind, type PageKey, type Row, type Sale, type SortColumn,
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
connection.query(`CREATE TABLE geo AS SELECT parcel_key, CAST(day AS DATE) AS date_mutation, latitude, longitude FROM (VALUES ('014270000A0001', '2022-01-01', 45.94, 4.77),
  ('014270000A0002', '2022-01-01', 45.9427, 4.77), ('014270000A0003', '2022-01-01', 46.0, 4.77),
  ('014270000A0004', '2021-08-01', 45.94, 4.77), ('014270000A0004', '2025-01-01', 46.0, 4.77),
  ('014270000A0005', '2021-08-01', 46.0, 4.77), ('014270000A0005', '2025-01-01', 45.9401, 4.77)) AS t(parcel_key, day, latitude, longitude)`);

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
  // Parcel 4 was published near the point, then far from it: its position is the most recent, as on the map. Parcel 5, the other way round.
  assert.deepEqual(near(150), ["014270000A0001", "014270000A0005"]);
  assert.deepEqual(near(400), ["014270000A0001", "014270000A0002", "014270000A0005"]);
  assert.deepEqual(near(1), ["014270000A0001"]);
  assert.deepEqual(near(150), run<{ parcel_key: string }>(`SELECT parcel_key FROM (${positionsSql("geo")}) WHERE abs(latitude - 45.94) < 0.001 ORDER BY 1`).map((row) => row.parcel_key),
    "the parcels found by distance are those the map places there");
  assert.ok(Math.abs(metresBetween([45.94, 4.77], [45.9427, 4.77]) - 300) < 2);
  // The second parcel belongs to the land sale, which is shown with both its parcels.
  const { sales } = page({ row: [nearCondition(["014270000A0002"])] });
  assert.deepEqual(sales.map((sale) => [sale.price, sale.rows.length]), [[9000, 2]]);
  assert.deepEqual(prices({ row: [nearCondition([])] }), []);
  assert.equal(page({ row: [nearCondition(["014270000A0001"])] }).sales.length, 7);
});

/* ---------- The map: one pin per parcel, for every sale of a selection ---------- */

// A town of five parcels. The positions start in July 2021 and parcel 4 has none.
const on = (day: string, price: number, plan: string, more: Row = {}): Row => ({ ...base, date_mutation: day, valeur_fonciere: price, no_plan: plan, ...more });
const town = [
  on("2024-03-01", 300000, "2", { ...house, nature_culture: "S", surface_terrain: 500 }), on("2024-03-01", 300000, "1", { nature_culture: "J", surface_terrain: 300 }), // a house and a garden
  on("2023-05-10", 150000, "1", { ...flat, surface_reelle_bati: 50 }),
  on("2025-01-15", 200000, "1", { ...flat, surface_reelle_bati: 40 }),
  on("2025-01-15", 210000, "1", { ...flat, surface_reelle_bati: 45 }),                                   // the same parcel, the same day
  on("2022-02-02", 90000, "3", { nature_culture: "T", surface_terrain: 1000 }),
  on("2024-06-01", 250000, "3", house),
  on("2019-04-04", 80000, "2", { ...flat, surface_reelle_bati: 30 }),                                    // before the first position
  on("2024-09-09", 120000, "4", { ...flat, surface_reelle_bati: 35 }),                                   // a parcel without a position
  on("2024-10-10", 50000, "5", cellar),
];
create("town", town);
// Positions are published as floating-point numbers, like the columns of the sales.
connection.query(`CREATE TABLE spots AS SELECT parcel_key, CAST(day AS DATE) AS date_mutation, CAST(latitude AS DOUBLE) AS latitude, CAST(longitude AS DOUBLE) AS longitude FROM (VALUES
  ('014270000A0001', '2021-08-01', 45.9400, 4.7700), ('014270000A0001', '2025-01-15', 45.9401, 4.7701), ('014270000A0002', '2024-03-01', 45.9427, 4.77),
  ('014270000A0003', '2022-02-02', 46.0, 4.77), ('014270000A0005', '2024-10-10', 45.95, 4.78), ('014270000A0009', '2023-01-01', 47.0, 5.0)) AS t(parcel_key, day, latitude, longitude)`);

const dated = (row: Row): Row => typeof row.date_mutation === "number" ? { ...row, date_mutation: new Date(row.date_mutation).toISOString().slice(0, 10) } : row;
const newest = { column: "date_mutation", direction: "DESC" } as const;
/** Every sale of a selection as the page builds them, from the rows the export reads. */
function listed(part: Partial<Conditions> = {}, geography = "spots") {
  const keys = run<PageKey>(pageSql("town", conditions(part), newest));
  const rows = run<Row>(rowsSql("town", geography, conditions(part), pageSql("town", conditions(part), newest), false)).map(dated);
  return { keys, rows, sales: groupSales(rows, keys.map((key) => key.sale_key)) };
}
const pinned = (part: Partial<Conditions> = {}, limit?: number) => toPins(run<Row>(pinsSql("town", "spots", conditions(part), limit)));
const shape = (pins: ReturnType<typeof toPins>["pins"]) => pins.map((pin) => [pin.parcel.slice(-1), pin.sales, pin.kind, pin.day, pin.price]);

test("a parcel has one position, the most recent published", () => {
  const positions = run<Row>(`${positionsSql("spots")} ORDER BY parcel_key`);
  assert.deepEqual(positions.map((row) => [row.parcel_key, row.latitude, row.longitude]).slice(0, 2), [["014270000A0001", 45.9401, 4.7701], ["014270000A0002", 45.9427, 4.77]]);
  assert.equal(positions.length, 5);
  assert.deepEqual(run<Row>(positionsSql("spots", "SELECT '014270000A0003'")).map((row) => row.parcel_key), ["014270000A0003"]);
});

test("a sale is placed by its parcel, whatever its year: one dated before the positions is on the map", () => {
  const { rows, sales } = listed();
  const before = sales.find((sale) => sale.date === "2019-04-04")!;
  assert.deepEqual([before.parcelKey, before.latitude, before.longitude], ["014270000A0002", 45.9427, 4.77]);
  assert.deepEqual(sales.filter((sale) => sale.parcelKey === null).map((sale) => sale.price), [120000], "only the parcel without a position is left out");
  assert.ok(rows.every((row) => /^014270000A000\d$/.test(String(row.parcel_key))), "each row names its parcel");
  // The house and its garden are on two parcels: the pin is on the one of the house, though the other key is smaller.
  const two = sales.find((sale) => sale.price === 300000)!;
  assert.deepEqual([two.rows.length, two.parcelKey, two.latitude], [2, "014270000A0002", 45.9427]);
  // Without positions, the rows are those of the source: no parcel, no pin.
  const plain = listed({}, "");
  assert.equal("parcel_key" in plain.rows[0], false);
  assert.ok(plain.sales.every((sale) => sale.parcelKey === null && sale.latitude === null));
  // One known sale, as a pin opens it.
  const key = listed().keys.find((item) => item.day === "2019-04-04")!;
  const [opened] = groupSales(run<Row>(pageRowsSql("town", "spots", conditions(), [key]).replace(/sha256\(to_json\(.*?\)\)\)/s, "mutation_key")).map(dated), [key.sale_key]);
  assert.deepEqual([opened.key, opened.parcelKey, opened.price], [key.sale_key, "014270000A0002", 80000]);
});

test("the map has one pin per parcel, with its number of sales and the most recent one", () => {
  const { keys, sales } = listed();
  const { pins, parcels, located } = pinned();
  assert.equal(keys.length, 9);
  assert.deepEqual([parcels, located], [4, 8], "eight of the nine sales have a position, on four parcels");
  // Newest first. Parcel 1: three flats. Parcel 2: a house and a flat. Parcel 3: land and a house. Parcel 5: an outbuilding alone.
  assert.deepEqual(shape(pins).map((pin) => pin.slice(0, 4)), [["1", 3, "flat", "2025-01-15"], ["5", 1, "other", "2024-10-10"], ["3", 2, "other", "2024-06-01"], ["2", 2, "other", "2024-03-01"]]);
  assert.deepEqual(pins.map((pin) => [pin.latitude, pin.longitude]), [[45.9401, 4.7701], [45.95, 4.78], [46.0, 4.77], [45.9427, 4.77]]);
  // The same day on the same parcel: the greater key, in the query and on the page.
  const sameDay = keys.filter((key) => key.day === "2025-01-15").map((key) => key.sale_key).sort();
  assert.equal(pins[0].sale.sale_key, sameDay[1]);
  assert.deepEqual(pins[0].sale, { sale_key: sameDay[1], insee_code: "01427", day: "2025-01-15" });
  // Each sale is counted once, and the query agrees with the pins the page builds from the rows of the same sales.
  assert.equal(pins.reduce((sum, pin) => sum + pin.sales, 0), sales.filter((sale) => sale.parcelKey).length);
  const byParcel = (list: typeof pins) => [...list].sort((left, right) => left.parcel < right.parcel ? -1 : 1);
  assert.deepEqual(byParcel(pins), byParcel(pagePins(sales)));
});

test("the pins are those of the sales the list finds, whatever the filters", () => {
  const selections: Array<Partial<Conditions>> = [
    { row: ["type_local = 'Maison'"] }, { totals: ["land >= 400"] }, { totals: ["built <= 45"] }, { sale: ["date_mutation >= DATE '2024-01-01'"] },
    { row: ["type_local = 'Appartement'"], totals: ["built >= 40"], sale: ["valeur_fonciere < 250000"] }, { row: ["nature_culture = 'J'"] }, { sale: ["valeur_fonciere > 9000000"] },
  ];
  for (const part of selections) {
    const { keys, sales } = listed(part);
    const { pins, parcels, located } = pinned(part);
    const name = JSON.stringify(part);
    assert.equal(located, sales.filter((sale) => sale.parcelKey).length, name);
    assert.equal(parcels, pins.length, name);
    const byParcel = (list: typeof pins) => [...list].sort((left, right) => left.parcel < right.parcel ? -1 : 1);
    assert.deepEqual(byParcel(pins), byParcel(pagePins(sales)), name);
    assert.ok(pins.every((pin) => keys.some((key) => key.sale_key === pin.sale.sale_key)), name);
  }
  // A filter on one row keeps the whole sale: the house is found by its garden, and stays on the parcel of the house.
  assert.deepEqual(shape(pinned({ row: ["nature_culture = 'J'"] }).pins), [["2", 1, "house", "2024-03-01", 300000]]);
  assert.deepEqual(shape(pinned({ row: ["type_local = 'Maison'"] }).pins), [["3", 1, "house", "2024-06-01", 250000], ["2", 1, "house", "2024-03-01", 300000]]);
  // Totals are those of the sale: 800 m² of land for the house and its garden, 1,000 m² for the plot.
  assert.deepEqual(shape(pinned({ totals: ["land >= 400"] }).pins), [["2", 1, "house", "2024-03-01", 300000], ["3", 1, "land", "2022-02-02", 90000]]);
  assert.deepEqual(pinned({ sale: ["valeur_fonciere > 9000000"] }), { pins: [], parcels: 0, located: 0 });
});

test("beyond the limit, the map keeps the parcels of the most recent sales and still counts them all", () => {
  const { pins, parcels, located } = pinned({}, 2);
  assert.deepEqual(shape(pins).map((pin) => pin[0]), ["1", "5"]);
  assert.deepEqual([parcels, located], [4, 8]);
  assert.match(pinsSql("town", "spots", conditions()), new RegExp(`LIMIT ${MAP_PINS}$`));
});

test("a link to a sale is looked up by the key of the sale first, then by the keys of older links", () => {
  const [key] = listed().keys;
  assert.deepEqual(run<PageKey>(linkedSaleSql("town", conditions(), key.sale_key)).map((row) => [row.sale_key, row.insee_code, row.day]), [[key.sale_key, "01427", key.day]]);
  assert.deepEqual(run<PageKey>(linkedSaleSql("town", conditions({ sale: ["valeur_fonciere > 9000000"] }), key.sale_key)), []);
  assert.ok(!linkedSaleSql("town", conditions(), "abc").includes(MUTATION_KEY_SQL));
  assert.ok(linkedSaleSql("town", conditions(), "abc", true).includes(MUTATION_KEY_SQL));
});

test("the key of the first links is worked out as the published files had it", () => {
  // The seven values as the export wrote them: numbers without their zeros, text in lower case, nothing for a missing one.
  const written = JSON.stringify(["2024-03-12", "75056", "1", "75", "0", "ab", "123"]);
  const row = "SELECT DATE '2024-03-12' AS date_mutation, '75056' AS insee_code, '000001' AS no_disposition, '75' AS code_departement, '000' AS prefixe_section, ' AB ' AS section, '0123' AS no_plan";
  const [found] = run<{ key: string }>(`SELECT ${MUTATION_KEY_SQL} AS key FROM (${row})`);
  assert.equal(found.key, createHash("sha256").update(written).digest("hex"));
  const [missing] = run<{ key: string }>(`SELECT ${MUTATION_KEY_SQL} AS key FROM (${row.replace("'000' AS prefixe", "NULL AS prefixe")})`);
  assert.equal(missing.key, createHash("sha256").update(written.replace('"0"', '""')).digest("hex"));
});

test("around an address, reading only the communes of the parcels finds the same sales", () => {
  const around = (parcels: string[]) => ({ sale: [nearCommunes(parcels)], row: [nearCondition(parcels)] });
  for (const parcels of [["014270000A0002"], ["014270000A0001", "014270000A0003"], ["014270000A0004", "999990000A0001"], ["999990000A0001"]]) {
    const everywhere = listed({ row: [nearCondition(parcels)] });
    const narrowed = listed(around(parcels));
    assert.deepEqual(narrowed.keys.map((key) => key.sale_key), everywhere.keys.map((key) => key.sale_key), parcels.join());
    assert.deepEqual(pinned(around(parcels)), pinned({ row: [nearCondition(parcels)] }), parcels.join());
  }
  // The house is found by its garden, on parcel 1, with the three flats of that parcel; its pin stays on parcel 2.
  assert.deepEqual(shape(pinned(around(["014270000A0001"])).pins).map((pin) => pin.slice(0, 3)), [["1", 3, "flat"], ["2", 1, "house"]]);
  assert.deepEqual(listed(around(["999990000A0001"])).keys, []);
});

/* ---------- Prices year by year ---------- */

// Three years of a small market. 2022: flats at 2,000, 3,000 and 4,000 €/m², a house at 5,000. 2023: flats at 3,000 and 5,000,
// an exchange at 200, and two flats sold together. 2024: one flat at 6,000.
const dated$ = (day: string, price: number, surface: number, more: Row = {}) => sold(price, surface, { date_mutation: day, ...more });
create("seasons", [
  dated$("2022-02-01", 100000, 50), dated$("2022-05-01", 150000, 50), dated$("2022-12-31", 200000, 50), dated$("2022-03-03", 450000, 90, { type_local: "Maison" }),
  dated$("2023-01-01", 150000, 50), dated$("2023-06-10", 250000, 50), dated$("2023-07-01", 10000, 50, { nature_mutation: "Echange" }),
  dated$("2023-08-01", 700000, 60, { lot_1: "1" }), dated$("2023-08-01", 700000, 60, { lot_1: "2" }),
  dated$("2024-04-04", 240000, 40),
]);

test("median price per square metre year by year: the sales of the figures, cut by year", () => {
  const yearly = (part: Partial<Conditions> = {}, marketOnly = true) => toYearly(run<Row>(yearlyFiguresSql("seasons", conditions(part), marketOnly)));
  assert.deepEqual(yearly(), [
    { kind: "flat", year: 2022, used: 3, median: 3000 }, { kind: "house", year: 2022, used: 1, median: 5000 },
    { kind: "flat", year: 2023, used: 2, median: 4000 },
    { kind: "flat", year: 2024, used: 1, median: 6000 },
  ]);
  // With a chosen nature the exchange counts, as in the figures: 200, 3,000 and 5,000 €/m².
  assert.deepEqual(yearly({}, false).filter((line) => line.year === 2023), [{ kind: "flat", year: 2023, used: 3, median: 3000 }]);
  // Filters apply as they do to the figures and to the list.
  assert.deepEqual(yearly({ totals: ["built <= 45"] }), [{ kind: "flat", year: 2024, used: 1, median: 6000 }]);
  assert.deepEqual(yearly({ row: ["type_local = 'Maison'"] }), [{ kind: "house", year: 2022, used: 1, median: 5000 }]);
  assert.deepEqual(yearly({ sale: ["date_mutation >= DATE '2023-01-01'"] }).map((line) => line.year), [2023, 2024]);
  assert.deepEqual(yearly({ sale: ["valeur_fonciere > 9000000"] }), []);
  // Year by year, the sales used add up to those of the figures of the whole selection.
  for (const marketOnly of [true, false]) {
    const whole = toFigures(run<Row>(figuresSql("seasons", conditions(), marketOnly)));
    for (const line of whole) assert.equal(yearly({}, marketOnly).filter((item) => item.kind === line.kind).reduce((sum, item) => sum + item.used, 0), line.used, `${line.kind} ${marketOnly}`);
  }
});

/* ---------- The history of a parcel ---------- */

// A building on parcel 1, with flats sold several times; parcel 2 beside it; the same parcel number in another commune.
const lot = (day: string, price: number, lots: string[], more: Row = {}): Row => ({ ...base, date_mutation: day, valeur_fonciere: price, type_local: "Appartement", surface_reelle_bati: 40,
  nombre_pieces_principales: 2, nombre_lots: lots.length, ...Object.fromEntries(lots.map((value, index) => [`lot_${index + 1}`, value])), ...more });
create("building", [
  lot("2025-01-15", 163000, ["2"]),                                             // the open sale
  lot("2023-05-10", 140000, ["2"]),                                             // the same lot, earlier
  lot("2026-02-02", 300000, ["7", "2"]),                                        // lot 2 again, sold with lot 7
  lot("2024-06-01", 120000, ["5"]),
  lot("2022-01-01", 90000, ["9"]),
  lot("2021-09-09", 50000, ["30"], { type_local: "Dépendance", surface_reelle_bati: 0 }), lot("2021-09-09", 50000, ["4"], { no_plan: "2" }), // one sale on both parcels
  lot("2024-01-01", 200000, ["2"], { no_plan: "2" }),                           // lot 2 of the other parcel
  lot("2024-02-02", 210000, ["2"], { insee_code: "01004", commune: "AMBERIEU" }), // the same parcel number elsewhere
  { ...base, date_mutation: "2019-03-03", valeur_fonciere: 80000, nature_culture: "S", surface_terrain: 400, nombre_lots: 0 }, // the land, before the building
]);

test("the other sales of a parcel: those of the same lots first, then the most recent, whatever the search", () => {
  const rowsOf = (keys: PageKey[]) => groupSales(run<Row>(pageRowsSql("building", "", conditions(), keys).replace(/sha256\(to_json\(.*?\)\)\)/s, "mutation_key")).map(dated), keys.map((key) => key.sale_key));
  const [openKey] = run<PageKey>(pageSql("building", conditions({ sale: ["valeur_fonciere = 163000"] }), newest));
  const [open] = rowsOf([openKey]);
  const parcel = mainParcel(open)!;
  assert.deepEqual([parcel, lotsOn(open, parcel)], ["014270000A0001", ["2"]]);
  const keys = run<PageKey>(parcelSalesSql("building", parcel, lotsOn(open, parcel), open.key));
  const others = rowsOf(keys);
  assert.deepEqual(others.map((sale) => [sale.date, sale.price]), [["2026-02-02", 300000], ["2023-05-10", 140000], ["2024-06-01", 120000], ["2022-01-01", 90000], ["2021-09-09", 50000], ["2019-03-03", 80000]]);
  assert.ok(keys.every((key) => Number(key.total) === 6), "the total is the number of other sales");
  assert.deepEqual(others.find((sale) => sale.date === "2021-09-09")!.rows.length, 2, "a sale on two parcels is listed once, with all its rows");
  // Beyond the limit, the same lots are still there, and the total still counts every sale.
  const few = run<PageKey>(parcelSalesSql("building", parcel, ["2"], open.key, 2));
  assert.deepEqual(few.map((key) => [key.day, Number(key.total)]), [["2026-02-02", 6], ["2023-05-10", 6]]);
  // Without lots, and without a sale to leave out: the most recent first, the open sale among them.
  assert.deepEqual(run<PageKey>(parcelSalesSql("building", parcel)).map((key) => key.day), ["2026-02-02", "2025-01-15", "2024-06-01", "2023-05-10", "2022-01-01", "2021-09-09", "2019-03-03"]);
  assert.match(parcelSalesSql("building", parcel), new RegExp(`LIMIT ${HISTORY_SALES}$`));
  assert.deepEqual(run<PageKey>(parcelSalesSql("building", "014270000A0099")), []);
  assert.deepEqual(run<PageKey>(parcelSalesSql("building", "010040000A0001")).map((key) => key.day), ["2024-02-02"], "the same number in another commune is another parcel");
  // The same property and its change of price, from the sales read.
  assert.deepEqual(sameProperty(open, others).map((sale) => sale.date), ["2023-05-10", "2025-01-15"], "lot 2 sold with lot 7 is not the same property");
  const change = priceChanges([open, ...others]).get(open.key)!;
  assert.deepEqual([change.from.date, Math.round(change.ratio * 1000), change.years, change.months, change.days], ["2023-05-10", 164, 1, 8, 5]);
});

test("the key of a parcel is the same in the page and in the query engine", () => {
  create("keys", [{ ...base }, { ...base, prefixe_section: "", section: "AB", no_plan: "12" }, { ...base, prefixe_section: "12", section: "BY", no_plan: "123" },
    { ...base, insee_code: "2A004", prefixe_section: "001", section: "0B", no_plan: "1234" }, { ...base, section: "Z", no_plan: "9" }]);
  const rows = run<Row>(rowsSql("keys", "spots", conditions(), pageSql("keys", conditions(), newest), false));
  assert.equal(rows.length, 5);
  for (const row of rows) assert.equal(parcelKey(row), row.parcel_key);
  assert.deepEqual(rows.map((row) => String(row.parcel_key)).sort(), ["014270000A0001", "014270000Z0009", "01427000AB0012", "01427012BY0123", "2A0040010B1234"]);
});

/* ---------- The sales at an address ---------- */

const at = (number: string, repeat: string | null, type: string | null, name: string, more: Row = {}): Row => ({ ...base, insee_code: "33063", commune: "BORDEAUX", code_departement: "33",
  no_voie: number, btq: repeat, type_voie: type, voie: name, valeur_fonciere: 100000, ...more });
const streets = [
  at("66", null, "CRS", "DE L ARGONNE"), at("66", "B", "CRS", "DE L ARGONNE"), at("66", null, null, "DE L ARGONNE"), at("66", null, "RUE", "DE L ARGONNE"),
  at("66", null, "CRS", "DE L ARGONNE", { insee_code: "33522", commune: "TALENCE" }), at("6", null, "CRS", "DE L ARGONNE"), at("66", null, "AV", "DE L ARGONNE NORD"),
  at("66", null, "CRS", "ARGONNE"),
  at("12", null, "AV", "DU MAL DE LATTRE DE TASSIG"), at("12", null, "AV", "DU MAL DE LATTRE"), at("5", null, "RUE", "DU GAL DE GAULLE"), at("5", null, "RUE", "DU GEN DE GAULLE"),
  at("5", null, "PL", "ST MICHEL"), at("5", null, "PL", "SAINT MICHEL"), at("5", null, "RUE", "DU PROF DR PDT CDT LT COL X"),
  at("5", null, "RUE", "STE CATHERINE"), at("5", null, "RUE", "SAINTE-CATHERINE"), at("5", "-", "RUE", "SAINTE CATHERINE"), at("5", ".", "RUE", "SAINT CATHERINE"),
  at("7", null, null, "ALLEE DES CHENES"), at("7", null, "ALL", "DES CHENES"), at("7", null, "IMP", "DES CHENES"),
  at("9", null, "CHE", "DU MOULIN"), at("9", null, "CHEM", "DU MOULIN"), at("9", null, "RTE", "DU MOULIN"),
  at("3", "T", "RUE", "PASTEUR"), at("3", "Q", "RUE", "PASTEUR"), at("3", "A", "RUE", "PASTEUR"), at("3", null, "RUE", "PASTEUR"),
  at("12", null, null, "L HERMITAGE"), at("12", "L", null, "HERMITAGE"), at("8", null, "VC", "DE LA GARE"), at("4", null, "GR", "GRANDE RUE"),
  at("2", null, "RPT", "DE L EUROPE"), at("1", null, "RUE", "D'ORNANO"),
  // Around the point of "10 rue du 8 Mai 1945": the same street under another name, on parcel 1; other streets and repeats there too.
  at("10", null, "RUE", "DU HUIT MAI 1945", { insee_code: "01427", section: "A", no_plan: "1" }), at("10", "B", "RUE", "DU HUIT MAI 1945", { insee_code: "01427", section: "A", no_plan: "1" }),
  at("10", null, "RUE", "VICTOR HUGO", { insee_code: "01427", section: "A", no_plan: "1" }), at("10", null, "RUE", "DU HUIT MAI 1945", { insee_code: "01427", section: "A", no_plan: "3" }),
].map((row, index) => ({ ...row, valeur_fonciere: 100000 + index })); // One sale per row: the price tells them apart.
create("streets", streets);

/** The rows found at a typed address, as "number repeat type name". */
const found = (typed: string, insee = "33063", near: string[] = []) => run<Row>(`SELECT no_voie, coalesce(btq, '') AS btq, coalesce(type_voie, '') AS type_voie, voie, insee_code FROM streets
  WHERE ${atAddressCondition(typed, insee, near)} ORDER BY valeur_fonciere`).map((row) => [row.no_voie, row.btq, row.type_voie, row.voie].filter(Boolean).join(" ") + (row.insee_code === insee ? "" : ` (${row.insee_code})`));

test("the sales at an address: the same number, the same repeat, a street type that agrees, the same street name", () => {
  // Not the "bis", not the other communes, not the other numbers, not a street type that differs, not a longer name; a row without a type is kept.
  assert.deepEqual(found("66 Cours de l'Argonne"), ["66 CRS DE L ARGONNE", "66 DE L ARGONNE"]);
  assert.deepEqual(found("66 cours de l’Argonne"), found("66 Cours de l'Argonne"), "whatever the apostrophe and the capitals");
  assert.deepEqual(found("66 rue de l'Argonne"), ["66 DE L ARGONNE", "66 RUE DE L ARGONNE"], "the same name under another street type is another street");
  assert.deepEqual(found("66 Cours de l'Argonne", "33522"), ["66 CRS DE L ARGONNE"], "in the commune of the address only");
  assert.deepEqual(found("66 bis cours de l'Argonne"), ["66 B CRS DE L ARGONNE"]);
  assert.deepEqual(found("66bis cours de l'Argonne"), ["66 B CRS DE L ARGONNE"]);
  assert.deepEqual(found("66 B cours de l'Argonne"), ["66 B CRS DE L ARGONNE"]);
  assert.deepEqual(found("66 Argonne"), ["66 CRS ARGONNE"], "a name is compared whole, not looked for inside the others");
  assert.deepEqual(found("66 avenue de l'Argonne"), ["66 DE L ARGONNE"]);
  assert.deepEqual(found("67 cours de l'Argonne"), []);
  assert.equal(atAddressCondition("cours de l'Argonne", "33063"), "FALSE", "without a number, no address");
  assert.equal(atAddressCondition("66", "33063"), "FALSE", "without a street, no address");
});

test("the sales at an address: repeats as DVF writes them", () => {
  assert.deepEqual(found("3 ter rue Pasteur"), ["3 T RUE PASTEUR"]);
  assert.deepEqual(found("3 quater rue Pasteur"), ["3 Q RUE PASTEUR"]);
  assert.deepEqual(found("3 A rue Pasteur"), ["3 A RUE PASTEUR"], "a letter is itself");
  assert.deepEqual(found("3a rue Pasteur"), ["3 A RUE PASTEUR"]);
  assert.deepEqual(found("3 rue Pasteur"), ["3 RUE PASTEUR"], "none typed: none in the data");
  // A single letter after the number is a repeat or the start of the name: both are read.
  assert.deepEqual(found("12 L'Hermitage"), ["12 L HERMITAGE", "12 L HERMITAGE"]);
});

test("the sales at an address: names shortened or cut by DVF, and street words written as names", () => {
  assert.deepEqual(found("12 avenue du Maréchal de Lattre de Tassigny"), ["12 AV DU MAL DE LATTRE DE TASSIG"], "a name of 26 characters is the start of the typed one; a shorter one is not");
  assert.deepEqual(found("12 avenue du Mal de Lattre"), ["12 AV DU MAL DE LATTRE"]);
  assert.deepEqual(found("5 rue du Général de Gaulle"), ["5 RUE DU GAL DE GAULLE", "5 RUE DU GEN DE GAULLE"]);
  assert.deepEqual(found("5 place Saint-Michel"), ["5 PL ST MICHEL", "5 PL SAINT MICHEL"]);
  assert.deepEqual(found("5 place St Michel"), found("5 place Saint-Michel"), "spelled out on both sides");
  // "STE" and "SAINTE" are one word; a repeat made of punctuation is none; "SAINT CATHERINE" is another name.
  assert.deepEqual(found("5 rue Sainte-Catherine"), ["5 RUE STE CATHERINE", "5 RUE SAINTE-CATHERINE", "5 - RUE SAINTE CATHERINE"]);
  assert.deepEqual(found("5 rue du Professeur Docteur Président Commandant Lieutenant Colonel X"), ["5 RUE DU PROF DR PDT CDT LT COL X"]);
  assert.deepEqual(found("7 allée des Chênes"), ["7 ALLEE DES CHENES", "7 ALL DES CHENES"], "the street word is sometimes part of the name");
  assert.deepEqual(found("9 chemin du Moulin"), ["9 CHE DU MOULIN", "9 CHEM DU MOULIN"], "two ways to write one street type");
  assert.deepEqual(found("9 route du Moulin"), ["9 RTE DU MOULIN"]);
  assert.deepEqual(found("2 rond-point de l'Europe"), ["2 RPT DE L EUROPE"]);
  assert.deepEqual(found("1 rue d'Ornano"), ["1 RUE D'ORNANO"], "punctuation in the data is read as a space");
  // As the page writes them: a street type it does not know is written as it is, and "GR GRANDE RUE" once.
  assert.deepEqual(found("8 VC de la Gare"), ["8 VC DE LA GARE"]);
  assert.deepEqual(found("4 Grande Rue"), ["4 GR GRANDE RUE"]);
});

test("the sales at an address: found by their number on a parcel around its point, when the street is written another way", () => {
  assert.deepEqual(found("10 rue du 8 Mai 1945", "01427"), [], "by the text alone, the street written in full is not found");
  // Same number, same repeat, a name that ends with the same word, on the parcel around the point. Not the other parcel, the "bis" or the other street.
  assert.deepEqual(found("10 rue du 8 Mai 1945", "01427", ["014270000A0001"]), ["10 RUE DU HUIT MAI 1945"]);
  assert.deepEqual(found("10 bis rue du 8 Mai 1945", "01427", ["014270000A0001"]), ["10 B RUE DU HUIT MAI 1945"]);
  assert.deepEqual(found("10 rue du 8 Mai 1945", "33063", ["014270000A0001", "014270000A0003"]).length, 2, "the parcels may be in the commune next to that of the address");
  // With the positions of the test: parcel 1 is 14 m from the point, parcel 3 kilometres away.
  const near = run<{ parcel_key: string }>(nearParcelsSql("spots", 45.94, 4.77, 100)).map((row) => row.parcel_key);
  assert.deepEqual(near, ["014270000A0001"]);
  const keys = run<PageKey>(addressSalesSql("streets", atAddressCondition("10 rue du 8 Mai 1945", "01427", near)));
  assert.deepEqual(keys.map((key) => [key.insee_code, key.day, Number(key.total)]), [["01427", "2024-03-01", 1]]);
});

test("the sales of an address are listed the most recent first, with their number before the limit", () => {
  create("years66", ["2021-08-01", "2026-06-30", "2023-05-10", "2025-04-29"].map((day, index) => at("66", null, "CRS", "DE L ARGONNE", { date_mutation: day, valeur_fonciere: 100000 + index })));
  const condition = atAddressCondition("66 Cours de l'Argonne", "33063");
  assert.deepEqual(run<PageKey>(addressSalesSql("years66", condition)).map((key) => [key.day, Number(key.total)]), [["2026-06-30", 4], ["2025-04-29", 4], ["2023-05-10", 4], ["2021-08-01", 4]]);
  assert.deepEqual(run<PageKey>(addressSalesSql("years66", condition, 2)).map((key) => [key.day, Number(key.total)]), [["2026-06-30", 4], ["2025-04-29", 4]]);
  assert.deepEqual(run<PageKey>(addressSalesSql("years66", atAddressCondition("1 rue Inconnue", "33063"))), []);
});

test("around an address, the sales at the address itself are found by its text, with or without a position", () => {
  const place = { insee_code: "33063", kind: "commune", address: "66 Cours de l'Argonne" };
  const scope = { place, department: "33", year: "all" };
  const filters = { ...EMPTY_FILTERS, address: "66 Cours de l'Argonne", radius: "300" };
  const rows = (parcels: string[]) => { const { sale, row } = buildConditions(filters, scope, parcels);
    return run<Row>(`SELECT no_voie, coalesce(type_voie, '') AS type_voie, voie FROM streets WHERE ${[...sale, ...row].join(" AND ")} ORDER BY valeur_fonciere`).map((item) => `${item.no_voie} ${item.type_voie} ${item.voie}`); };
  // No parcel around has a position: the address itself is found all the same, and nothing else.
  assert.deepEqual(rows([]), ["66 CRS DE L ARGONNE", "66  DE L ARGONNE"]);
  // A parcel of another commune around the point: its sales, and those of the address.
  assert.deepEqual(rows(["014270000A0003"]), ["66 CRS DE L ARGONNE", "66  DE L ARGONNE", "10 RUE DU HUIT MAI 1945"]);
  assert.deepEqual(buildConditions(filters, scope, ["014270000A0003"]).sale, ["code_departement = '33'", "insee_code IN ('33063', '01427')"]);
  assert.deepEqual(buildConditions(filters, scope, []).sale, ["code_departement = '33'", "insee_code IN ('33063')"], "the commune of the address is read even when no parcel is found");
  assert.equal(nearCommunes(["014270000A0003", "014270000A0001"], ["33063"]), "insee_code IN ('33063', '01427')");
  // An address without a number has no sale of its own: the distance alone.
  assert.deepEqual(buildConditions(filters, { ...scope, place: { ...place, address: "Cours de l'Argonne" } }, []).row, ["FALSE"]);
});

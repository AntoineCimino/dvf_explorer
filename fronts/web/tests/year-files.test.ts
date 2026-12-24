import assert from "node:assert/strict";
import test from "node:test";
import { namedCommunes, namedPlaces, neededYears } from "../src/year-files.ts";

const years = ["2026", "2025", "2024", "2014"];
const needs = { years, year: "2026", indicators: false, hasPlace: false, everyPlace: false };

test("the first screen and the sales read no indicator, and the recent places only", () => {
  assert.deepEqual(neededYears(needs), { kpis: [], places: ["2026", "2025"] });
  assert.deepEqual(neededYears({ ...needs, year: "all", hasPlace: true }), { kpis: [], places: ["2026", "2025"] });
});

test("the indicators read the year shown, or every year for a place and for every year", () => {
  assert.deepEqual(neededYears({ ...needs, indicators: true }).kpis, ["2026"]);
  assert.deepEqual(neededYears({ ...needs, indicators: true, hasPlace: true }).kpis, years);
  assert.deepEqual(neededYears({ ...needs, indicators: true, year: "all" }).kpis, years);
});

test("an old year also brings its own places", () => {
  assert.deepEqual(neededYears({ ...needs, indicators: true, year: "2014" }), { kpis: ["2014"], places: ["2026", "2025", "2014"] });
});

test("every year shown together does not read the older places, an unknown name does", () => {
  assert.deepEqual(neededYears({ ...needs, year: "all" }).places, ["2026", "2025"]);
  assert.deepEqual(neededYears({ ...needs, everyPlace: true }).places, years);
});

test("rows without a commune name cannot break the search or the table", () => {
  assert.deepEqual(namedPlaces([{ label: null }, { label: "BORDEAUX" }]), [{ label: "BORDEAUX" }]);
  assert.deepEqual(namedPlaces(undefined), []);
  assert.deepEqual(namedCommunes([{ commune: null, insee_code: "29246" }]), [{ commune: "Commune 29246", insee_code: "29246" }]);
});

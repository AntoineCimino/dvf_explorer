import assert from "node:assert/strict";
import test from "node:test";
import { namedCommunes, namedPlaces, neededYears } from "../src/year-files.ts";

const years = ["2026", "2025", "2024", "2014"];

test("the first screen reads one year of indicators and the recent places", () => {
  assert.deepEqual(neededYears({ years, year: "2026", hasPlace: false, everyPlace: false }),
    { kpis: ["2026"], places: ["2026", "2025"] });
});

test("an old year also brings its own places", () => {
  assert.deepEqual(neededYears({ years, year: "2014", hasPlace: false, everyPlace: false }),
    { kpis: ["2014"], places: ["2026", "2025", "2014"] });
});

test("a place needs every indicator, an unknown name needs every place", () => {
  assert.deepEqual(neededYears({ years, year: "2026", hasPlace: true, everyPlace: false }).kpis, years);
  assert.deepEqual(neededYears({ years, year: "2026", hasPlace: false, everyPlace: true }).places, years);
  assert.deepEqual(neededYears({ years, year: "all", hasPlace: false, everyPlace: false }), { kpis: years, places: years });
});

test("rows without a commune name cannot break the search or the table", () => {
  assert.deepEqual(namedPlaces([{ label: null }, { label: "BORDEAUX" }]), [{ label: "BORDEAUX" }]);
  assert.deepEqual(namedPlaces(undefined), []);
  assert.deepEqual(namedCommunes([{ commune: null, insee_code: "29246" }]), [{ commune: "Commune 29246", insee_code: "29246" }]);
});

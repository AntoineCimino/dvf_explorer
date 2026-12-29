import assert from "node:assert/strict";
import test from "node:test";
import { listPlaces, matchPlaces } from "../src/places.ts";
import type { Place } from "../src/published.ts";

const commune = (label: string, insee_code: string, code_postal: string): Place =>
  ({ label, kind: "commune", insee_code, department: insee_code.slice(0, 2), code_postal });
// A commune is published with one postcode, each of its sections with its own.
const section = (of: Place, name: string, code_postal = of.code_postal): Place =>
  ({ ...of, kind: "section", label: `${of.label} · section ${name}`, section: name, code_postal });
const bordeaux = commune("BORDEAUX", "33063", "33000");
const gueret = commune("GUERET", "23096", "23000");
const nice = commune("NICE", "06088", "6000"); // Published without its leading zero.
const paris7 = commune("PARIS 07", "75107", "75007");
// In the order of the published lists: by name.
const places: Place[] = [
  commune("ARTIGUES-PRES-BORDEAUX", "33013", "33370"), bordeaux, section(bordeaux, "BY", "33800"), section(bordeaux, "DC"),
  gueret, section(gueret, "AB"),
  commune("LYON 1ER", "69381", "69001"), commune("LYON 6EME", "69386", "69006"),
  commune("MARSEILLE 13EME", "13213", "13013"), commune("MARSEILLE 1ER", "13201", "13001"),
  nice, section(nice, "AC", "6200"),
  commune("PARIS 01", "75101", "75001"), paris7, section(paris7, "AB"), commune("PARIS 11", "75111", "75011"), commune("PARIS 17", "75117", "75017"),
  commune("SAINT DENIS", "97411", "97400"), commune("SAINT-DENIS", "93066", "93200"), commune("SAINT-DENIS-D'ANJOU", "53210", "53290"),
  commune("THIERS", "63430", "63300"),
];
const found = (text: string) => matchPlaces(places, text).map((item) => `${item.label} ${item.code_postal}`);

test("a place is found by its name or its postcode, the exact name first and sections last", () => {
  assert.deepEqual(found("bordeaux"), ["BORDEAUX 33000", "ARTIGUES-PRES-BORDEAUX 33370", "BORDEAUX · section BY 33800", "BORDEAUX · section DC 33000"]);
  assert.deepEqual(found("saint denis"), ["SAINT DENIS 97400", "SAINT-DENIS 93200", "SAINT-DENIS-D'ANJOU 53290"], "a hyphen or a space, as published");
  assert.deepEqual(found("Guéret"), ["GUERET 23000", "GUERET · section AB 23000"], "the published names have no accent");
  assert.deepEqual(found("bordeaux section by"), ["BORDEAUX · section BY 33800"]);
  assert.deepEqual(found("33000"), ["BORDEAUX 33000", "BORDEAUX · section DC 33000"]);
  assert.deepEqual(found("06000"), ["NICE 6000"], "a postcode published without its leading zero");
  assert.deepEqual(found("Saint Denis 9"), found("saint-denis 9"));
  assert.deepEqual(found("xyz"), []);
  assert.deepEqual(found("  "), []);
  assert.equal(matchPlaces(places, "e", 3).length, 3, "no more than asked");
});

test("the number of an arrondissement, however it is written", () => {
  // Enter opens the first answer: "Paris 7" must not be the 1st arrondissement, whose postcode also starts with 7.
  assert.deepEqual(found("Paris 7"), ["PARIS 07 75007", "PARIS 07 · section AB 75007"]);
  assert.deepEqual(found("paris 7e"), ["PARIS 07 75007", "PARIS 07 · section AB 75007"]);
  assert.deepEqual(found("Paris 07"), ["PARIS 07 75007", "PARIS 07 · section AB 75007"]);
  assert.deepEqual(found("Paris 1"), ["PARIS 01 75001", "PARIS 11 75011", "PARIS 17 75017"], "the 1st, then those the number may become");
  assert.deepEqual(found("Paris 11"), ["PARIS 11 75011"]);
  assert.deepEqual(found("Lyon 6"), ["LYON 6EME 69006"]);
  assert.deepEqual(found("Lyon 6ème"), ["LYON 6EME 69006"]);
  assert.deepEqual(found("Marseille 1"), ["MARSEILLE 1ER 13001", "MARSEILLE 13EME 13013"]);
  assert.deepEqual(found("Marseille 1er"), ["MARSEILLE 1ER 13001"]);
  assert.deepEqual(found("Marseille 13"), ["MARSEILLE 13EME 13013"], "not every arrondissement of the department 13");
});

test("a commune written with its postcode, or with the first digits of it", () => {
  assert.deepEqual(found("Guéret 23000"), ["GUERET 23000", "GUERET · section AB 23000"]);
  assert.deepEqual(found("23000 Guéret"), ["GUERET 23000", "GUERET · section AB 23000"]);
  assert.deepEqual(found("Guéret 2"), ["GUERET 23000", "GUERET · section AB 23000"], "while the postcode is being typed");
  assert.deepEqual(found("Saint-Denis 97400"), ["SAINT DENIS 97400"]);
  assert.deepEqual(found("saint denis 93"), ["SAINT-DENIS 93200"]);
  assert.deepEqual(found("saint denis 9"), ["SAINT DENIS 97400", "SAINT-DENIS 93200"]);
  assert.deepEqual(found("Paris 75011"), ["PARIS 11 75011"]);
  assert.deepEqual(found("Paris 11 75011"), ["PARIS 11 75011"]);
  assert.deepEqual(found("Paris 75"), ["PARIS 01 75001", "PARIS 07 75007", "PARIS 11 75011", "PARIS 17 75017", "PARIS 07 · section AB 75007"]);
  assert.deepEqual(found("Thiers 6"), ["THIERS 63300"]);
  assert.deepEqual(found("Guéret 33000"), [], "the name and the postcode must both fit");
  assert.deepEqual(found("12 23000"), [], "two numbers are not a name and a postcode");
  assert.deepEqual(found("Bordeaux 12"), [], "a street number is not a postcode of Bordeaux");
});

test("a commune is found by any of its postcodes, before its sections", () => {
  // Bordeaux is published with 33000 only; its section BY is in 33800.
  assert.deepEqual(found("Bordeaux 33800"), ["BORDEAUX 33000", "BORDEAUX · section BY 33800"]);
  assert.deepEqual(found("Nice 06200"), ["NICE 6000", "NICE · section AC 6200"]);
  assert.deepEqual(found("Nice 06000"), ["NICE 6000"]);
  assert.deepEqual(found("Bordeaux 33"), ["BORDEAUX 33000", "ARTIGUES-PRES-BORDEAUX 33370", "BORDEAUX · section BY 33800", "BORDEAUX · section DC 33000"]);
  // The postcode alone: Enter opens the first answer, which must be the commune, not one of its sections.
  assert.deepEqual(found("33800"), ["BORDEAUX 33000", "BORDEAUX · section BY 33800"]);
  assert.deepEqual(found("06200"), ["NICE 6000", "NICE · section AC 6200"]);
  assert.deepEqual(found("6200"), ["NICE 6000", "NICE · section AC 6200"]);
  assert.deepEqual(found("338"), ["BORDEAUX 33000", "BORDEAUX · section BY 33800"], "while the postcode is being typed");
  // A commune listed twice, with and without its postcode, is given once.
  const twice = [commune("SAINT DENIS", "93066", ""), commune("SAINT-DENIS", "93066", "93200"), section(commune("SAINT-DENIS", "93066", "93200"), "AB")];
  assert.deepEqual(matchPlaces(twice, "93200").map((item) => item.label), ["SAINT-DENIS", "SAINT-DENIS · section AB"]);
  assert.deepEqual(matchPlaces(twice, "saint denis 93").map((item) => item.label), ["SAINT-DENIS", "SAINT-DENIS · section AB"]);
});

test("the published list gives the communes, then their sections, each with its postcode", () => {
  const listed = listPlaces([
    { insee_code: "33063", label: "BORDEAUX", department: "33", code_postal: "33000", sections: { "33800": ["BY"], "33000": ["AB", "DC"], "": ["ZZ"] } },
    { insee_code: "23096", label: "GUERET", department: "23", code_postal: "23000", sections: {} },
  ]);
  assert.deepEqual(listed.map((item) => `${item.kind} ${item.label} ${item.code_postal}`), [
    "commune BORDEAUX 33000", "commune GUERET 23000",
    "section BORDEAUX · section AB 33000", "section BORDEAUX · section BY 33800", "section BORDEAUX · section DC 33000", "section BORDEAUX · section ZZ ",
  ]);
  assert.deepEqual(listed[3], { label: "BORDEAUX · section BY", kind: "section", insee_code: "33063", department: "33", code_postal: "33800", section: "BY" });
  assert.deepEqual(matchPlaces(listed, "33800").map((item) => item.label), ["BORDEAUX", "BORDEAUX · section BY"]);
});

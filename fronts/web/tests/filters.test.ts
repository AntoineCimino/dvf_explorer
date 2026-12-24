import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_FILTERS, addressCondition, atAddressCondition, buildConditions, filterCount, filterTags, plainText, readAddress, sqlNumber, validateFilters, type Filters } from "../src/filters.ts";

const filters = (part: Partial<Filters>): Filters => ({ ...EMPTY_FILTERS, ...part });
const bordeaux = { place: { insee_code: "33063", kind: "commune" }, department: "33", year: "2024" };

test("an empty filter is no limit, and a wrong value is refused with a message", () => {
  assert.equal(sqlNumber(""), "");
  assert.equal(sqlNumber("12,5"), "12.5");
  assert.equal(sqlNumber("-1"), "");
  assert.equal(validateFilters(EMPTY_FILTERS), "");
  assert.equal(validateFilters(filters({ minPrice: "abc" })), "Valeur incorrecte pour le prix : saisissez un nombre positif.");
  assert.equal(validateFilters(filters({ minSurface: "80", maxSurface: "40" })), "La valeur minimale de la surface bâtie doit être inférieure à sa valeur maximale.");
  assert.equal(validateFilters(filters({ from: "2024-06-01", to: "2024-01-01" })), "La date de début doit précéder la date de fin.");
  assert.equal(validateFilters(filters({ postalCode: "3300" })), "Saisissez un code postal à cinq chiffres.");
  // A day that does not exist would stop the query engine: it is refused, and never reaches a query.
  assert.equal(validateFilters(filters({ from: "2024-99-99" })), "La date de début est invalide.");
  assert.equal(validateFilters(filters({ to: "2024-02-30" })), "La date de fin est invalide.");
  assert.equal(validateFilters(filters({ from: "2024-02-29", to: "2024-12-31" })), "");
  assert.deepEqual(buildConditions(filters({ from: "2024-99-99" }), { place: null, department: "all", year: "all" }).sale, []);
});

test("an address is compared as DVF writes it: no accent, no apostrophe, street type apart", () => {
  assert.equal(plainText("Cours de l’Argonne"), "COURS DE L ARGONNE");
  assert.match(addressCondition("66 Cours de l'Argonne"), /TRY_CAST\(no_voie AS INTEGER\) = 66 AND .* LIKE '%DE L ARGONNE%'/);
  assert.match(addressCondition("12 bis avenue des Érables"), /= 12 AND .* LIKE '%DES ERABLES%'/);
  assert.match(addressCondition("AV JEAN-JAURES"), /LIKE '%JEAN JAURES%'/);
  assert.doesNotMatch(addressCondition("argonne"), /no_voie/);
  assert.match(addressCondition("Grande Rue"), /LIKE '%GRANDE RUE%'/, "a street name is not mistaken for a type");
  assert.match(addressCondition("rue"), /LIKE '%RUE%'/, "a single word is searched as it is");
  assert.equal(addressCondition("'; DROP TABLE x --"), "(regexp_replace(upper(strip_accents(coalesce(voie, ''))), '[^A-Z0-9]+', ' ', 'g') LIKE '%DROP TABLE X%')");
  assert.equal(addressCondition("''"), "FALSE");
  // The whole street: the number is left out, unless nothing else was given.
  assert.doesNotMatch(addressCondition("66 Cours de l'Argonne", true), /no_voie/);
  assert.match(addressCondition("66 Cours de l'Argonne", true), /LIKE '%DE L ARGONNE%'/);
  assert.match(addressCondition("66", true), /no_voie AS INTEGER\) = 66/);
});

test("conditions: what belongs to the sale, to one row, to the totals shown", () => {
  const conditions = buildConditions(filters({ minPrice: "100000", maxSurface: "80", rooms: "6", localType: "Maison", mutation: "Vente",
    postalCode: "33000", from: "2024-01-01", minLand: "200" }), bordeaux);
  assert.deepEqual(conditions.sale, ["insee_code = '33063'", "code_departement = '33'", "date_mutation >= DATE '2024-01-01'",
    "EXTRACT(YEAR FROM date_mutation) = 2024", "valeur_fonciere >= 100000", "nature_mutation = 'Vente'"]);
  assert.deepEqual(conditions.row, ["lpad(code_postal, 5, '0') = '33000'", "nombre_pieces_principales >= 6", "type_local = 'Maison'"]);
  assert.deepEqual(conditions.totals, ["built <= 80", "land >= 200"]);
});

test("conditions: whole country, every year, a section, a quote in a value", () => {
  assert.deepEqual(buildConditions(EMPTY_FILTERS, { place: null, department: "all", year: "all" }), { sale: [], row: [], totals: [] });
  const section = buildConditions(EMPTY_FILTERS, { place: { insee_code: "33063", kind: "section", section: "BY" }, department: "33", year: "all" });
  assert.deepEqual(section.row, ["concat(coalesce(nullif(prefixe_section, ''), ''), coalesce(section, '')) = 'BY'"]);
  assert.deepEqual(buildConditions(filters({ mutation: "Vente en l'état futur d'achèvement" }), { place: null, department: "all", year: "all" }).sale,
    ["nature_mutation = 'Vente en l''état futur d''achèvement'"]);
  assert.deepEqual(buildConditions(EMPTY_FILTERS, { place: null, department: "75", year: "all" }).sale, ["code_departement = '75'"]);
});

test("around an address, the distance replaces the commune and the text of the address", () => {
  const near = buildConditions(filters({ address: "66 Cours de l'Argonne", radius: "300" }), bordeaux, ["33063000BY0012"]);
  // Not the commune of the address: those of the parcels around it, which are the only ones read.
  assert.deepEqual(near.sale, ["code_departement = '33'", "insee_code IN ('33063')", "EXTRACT(YEAR FROM date_mutation) = 2024"]);
  assert.equal(near.row.length, 1);
  assert.match(near.row[0], /IN \(SELECT unnest\(\['33063000BY0012'\]\)\)$/);
  const border = buildConditions(filters({ radius: "300" }), bordeaux, ["33063000BY0012", "33522000AB0001", "33522000AB0002"]);
  assert.equal(border.sale[1], "insee_code IN ('33063', '33522')", "the distance crosses the limit of the commune");
  assert.match(border.row[0], /IN \(SELECT unnest\(\['33063000BY0012', '33522000AB0001', '33522000AB0002'\]\)\)$/);
  const none = buildConditions(filters({ address: "66 Cours de l'Argonne", radius: "300" }), bordeaux, []);
  assert.deepEqual(none.row, ["FALSE"], "no parcel around: no sale, not every sale, and not the street of the address instead");
  assert.deepEqual(none.sale, near.sale.filter((condition) => !condition.startsWith("insee_code")), "and no commune to name");
  // Without positions for the year, the text of the address is used.
  const street = buildConditions(filters({ address: "66 Cours de l'Argonne", radius: "300" }), bordeaux, null, true);
  assert.match(street.row[0], /LIKE '%DE L ARGONNE%'/);
  assert.doesNotMatch(street.row[0], /no_voie/);
  assert.ok(street.sale.includes("insee_code = '33063'"), "the street is searched in the commune");
});

test("a typed address is read as DVF writes one: a number, a repeat, a street type and a name", () => {
  assert.deepEqual(readAddress("66 Cours de l'Argonne"), { number: 66, readings: [{ repeat: "", types: ["CRS"], name: "DE L ARGONNE", full: "COURS DE L ARGONNE" }] });
  assert.deepEqual(readAddress("12 bis avenue des Érables")?.readings, [{ repeat: "B", types: ["AV"], name: "DES ERABLES", full: "AVENUE DES ERABLES" }]);
  assert.deepEqual(readAddress("12ter chemin du Moulin")?.readings, [{ repeat: "T", types: ["CHE", "CHEM"], name: "DU MOULIN", full: "CHEMIN DU MOULIN" }]);
  assert.deepEqual(readAddress("12 QUATER passage St-Jean")?.readings, [{ repeat: "Q", types: ["PAS", "PASS"], name: "SAINT JEAN", full: "PASSAGE SAINT JEAN" }]);
  assert.deepEqual(readAddress("3 rond-point du Gal Leclerc")?.readings, [{ repeat: "", types: ["RPT"], name: "DU GENERAL LECLERC", full: "ROND POINT DU GENERAL LECLERC" }]);
  // No street word: the name alone, whatever the street type of the row.
  assert.deepEqual(readAddress("5 La Croyère")?.readings, [{ repeat: "", types: null, name: "LA CROYERE", full: "LA CROYERE" }]);
  assert.deepEqual(readAddress("5 Grande Rue")?.readings, [{ repeat: "", types: null, name: "GRANDE RUE", full: "GRANDE RUE" }], "a street word inside the name is not its type");
  assert.deepEqual(readAddress("5 Cours")?.readings, [{ repeat: "", types: null, name: "COURS", full: "COURS" }], "a street word alone is a name");
  // A single letter after the number: a repeat, or the start of the name.
  assert.deepEqual(readAddress("12 L'Hermitage")?.readings, [{ repeat: "L", types: null, name: "HERMITAGE", full: "HERMITAGE" }, { repeat: "", types: null, name: "L HERMITAGE", full: "L HERMITAGE" }]);
  assert.deepEqual(readAddress("12 B rue Pasteur")?.readings.map((reading) => [reading.repeat, reading.name]), [["B", "PASTEUR"], ["", "B RUE PASTEUR"]]);
  assert.equal(readAddress("Cours de l'Argonne"), null);
  assert.equal(readAddress("66"), null);
  assert.equal(readAddress(""), null);
});

test("the condition of an address compares names only for the rows of its number, and takes nothing from the text as it is", () => {
  const condition = atAddressCondition("66 Cours de l'Argonne", "33063");
  assert.match(condition, /^\(CASE WHEN TRY_CAST\(no_voie AS INTEGER\) = 66 THEN \(insee_code = '33063' AND /);
  assert.match(condition, / ELSE FALSE END\)$/);
  assert.match(condition, /= 'DE L ARGONNE'/);
  assert.doesNotMatch(condition, /LIKE/, "a name is not looked for inside another");
  assert.doesNotMatch(atAddressCondition("66 rue '; DROP TABLE x --", "33'063"), /DROP TABLE x|33'063'/);
  assert.match(atAddressCondition("66 rue X", "33063", ["33063000EC0058"]), /IN \(SELECT unnest\(\['33063000EC0058'\]\)\)\) ELSE FALSE END\)$/);
});

test("applied filters are written in plain French", () => {
  const tags = filterTags(filters({ minPrice: "100000", maxPrice: "250000", minSurface: "40", rooms: "3", localType: "Dépendance",
    mutation: "Echange", from: "2024-01-01", postalCode: "33000", address: "Argonne" }));
  assert.deepEqual(tags.map((tag) => tag.label.replace(/\u00a0/g, " ")), ["Dépendance (cave, parking…)", "3 pièces", "Prix : de 100 000 € à 250 000 €",
    "Surface bâtie : 40 m² ou plus", "À partir du 01/01/2024", "Échange", "Code postal 33000", "Adresse : Argonne"]);
  assert.deepEqual(tags[2].keys, ["minPrice", "maxPrice"]);
  assert.deepEqual(tags[3].keys, ["minSurface"]);
  assert.deepEqual(filterTags(filters({ maxLand: "500", rooms: "6", to: "2024-12-31" })).map((tag) => tag.label.replace(/\u00a0/g, " ")),
    ["6 pièces ou plus", "Terrain : 500 m² au plus", "Jusqu’au 31/12/2024"]);
  assert.deepEqual(filterTags(filters({ address: "66 Cours de l'Argonne", radius: "300" })).map((tag) => [tag.keys, tag.label.replace(/\u00a0/g, " ")]),
    [[["radius"], "À moins de 300 m de l’adresse"]]);
  assert.equal(filterCount(EMPTY_FILTERS), 0);
  assert.equal(filterCount(filters({ rooms: "3", minPrice: "1", maxPrice: "2" })), 2);
});

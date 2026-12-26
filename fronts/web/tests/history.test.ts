import assert from "node:assert/strict";
import test from "node:test";
import { duration, elapsed, priceChange } from "../src/format.ts";
import { changeText, comparable, lotsOn, mainParcel, mainParcelName, priceChanges, propertyBasis, propertyId, sameProperty } from "../src/history.ts";
import { buildSale, parcelKey, type Row, type Sale } from "../src/sales.ts";

const base: Row = {
  date_mutation: "2024-03-01", nature_mutation: "Vente", valeur_fonciere: 300000, no_voie: "66", type_voie: "CRS", voie: "DE L ARGONNE",
  code_postal: "33000", commune: "BORDEAUX", insee_code: "33063", section: "EC", no_plan: "58", nombre_lots: 1,
};
const flat = (lot: string, more: Row = {}): Row => ({ ...base, type_local: "Appartement", surface_reelle_bati: 45, nombre_pieces_principales: 2, lot_1: lot, ...more });
const cellar = (lot: string, more: Row = {}): Row => ({ ...base, type_local: "Dépendance", surface_reelle_bati: 0, lot_1: lot, ...more });
const house = (more: Row = {}): Row => ({ ...base, type_local: "Maison", surface_reelle_bati: 90, nombre_pieces_principales: 4, nombre_lots: 0, nature_culture: "S", surface_terrain: 300, ...more });
const land = (more: Row = {}): Row => ({ ...base, nombre_lots: 0, nature_culture: "J", surface_terrain: 200, ...more });
/** A sale of these rows on a day, at a price, with a nature: its key says them. */
const sold = (day: string, price: number | null, rows: Row[], nature = "Vente"): Sale =>
  buildSale(`${day}/${price}`, rows.map((row) => ({ ...row, date_mutation: day, valeur_fonciere: price, nature_mutation: nature })));
const plain = (text: string) => text.replace(/\u00a0/g, " ");

test("the key of a parcel is the one the query engine builds: commune, prefix, section and plan, each at its width", () => {
  assert.equal(parcelKey(base), "33063000EC0058");
  assert.equal(parcelKey({ ...base, prefixe_section: "", section: "A", no_plan: "1" }), "330630000A0001");
  assert.equal(parcelKey({ ...base, prefixe_section: "12", section: "BY", no_plan: "123" }), "33063012BY0123");
  assert.equal(parcelKey({ ...base, insee_code: "2A004", prefixe_section: "001", section: "0B", no_plan: "1234" }), "2A0040010B1234");
  assert.equal(parcelKey({ ...base, section: null }), null, "no section: no parcel");
  assert.equal(parcelKey({ ...base, no_plan: "" }), null, "no plan number: no parcel");
});

test("the parcel of a sale: one with a building first, then the smallest key, and no position is needed", () => {
  const garden = land({ no_plan: "12" });
  assert.equal(mainParcel(sold("2024-03-01", 300000, [garden, house({ no_plan: "60" }), cellar("1", { no_plan: "59" })])), "33063000EC0060", "the house, though two keys are smaller");
  assert.equal(mainParcel(sold("2024-03-01", 300000, [house({ no_plan: "60" }), house({ no_plan: "7" })])), "33063000EC0007", "two buildings: the smallest key");
  assert.equal(mainParcel(sold("2024-03-01", 300000, [cellar("1", { no_plan: "59" }), garden])), "33063000EC0012", "an outbuilding is not a building");
  assert.equal(mainParcel(sold("2024-03-01", 300000, [land({ section: "ab" }), land({ section: "ZZ" })])), "33063000ZZ0058", "capital letters first, as in the query engine");
  assert.equal(mainParcel(sold("2024-03-01", 300000, [land({ section: null }), land({ no_plan: null })])), null);
  // The rows carry no position: the pin of the sale has no parcel, its history has one.
  const sale = sold("2024-03-01", 300000, [flat("2")]);
  assert.deepEqual([sale.parcelKey, mainParcel(sale), mainParcelName(sale)], [null, "33063000EC0058", "EC 58"]);
  assert.equal(mainParcelName(sold("2024-03-01", 1, [land({ prefixe_section: "012", no_plan: "7" })])), "012 EC 7");
  assert.equal(mainParcelName(sold("2024-03-01", 1, [land({ section: null })])), "");
});

test("a flat is recognised by its parcels and its lots", () => {
  assert.equal(propertyId(sold("2024-03-01", 163000, [flat("2")])), "L33063000EC0058:2");
  // A flat and its cellar, whatever the order of the rows and of the lots.
  const one = sold("2024-03-01", 200000, [flat("12", { lot_2: "4" }), cellar("31")]);
  const other = sold("2020-01-10", 150000, [cellar("31"), flat("4", { lot_2: "12" })]);
  assert.equal(propertyId(one), "L33063000EC0058:12|33063000EC0058:31|33063000EC0058:4");
  assert.equal(propertyId(other), propertyId(one));
  assert.notEqual(propertyId(sold("2024-03-01", 200000, [flat("12")])), propertyId(one), "without the cellar, another property");
  // Lots on two parcels: each lot goes with its parcel.
  assert.equal(propertyId(sold("2024-03-01", 200000, [flat("2"), cellar("2", { no_plan: "59" })])), "L33063000EC0058:2|33063000EC0059:2");
  assert.notEqual(propertyId(sold("2024-03-01", 200000, [flat("2", { no_plan: "59" })])), propertyId(sold("2024-03-01", 200000, [flat("2")])), "the same lot number on another parcel is another flat");
  assert.equal(propertyBasis(one), "Mêmes lots sur les mêmes parcelles.");
});

test("no identity where DVF does not say enough: lots missing on a row, land alone, several buildings, no surface", () => {
  assert.equal(propertyId(sold("2024-03-01", 200000, [flat("2"), flat("3", { lot_1: null })])), null, "a row without lot beside rows with lots");
  assert.equal(propertyId(sold("2024-03-01", 200000, [flat("2"), land()])), null, "a flat and land");
  assert.equal(propertyId(sold("2024-03-01", 50000, [land()])), null, "land alone");
  assert.equal(propertyId(sold("2024-03-01", 500000, [house(), house({ surface_reelle_bati: 60 })])), null, "two houses");
  assert.equal(propertyId(sold("2024-03-01", 500000, [house(), house()])), null, "two houses that read the same");
  assert.equal(propertyId(sold("2024-03-01", 500000, [house({ surface_reelle_bati: 0 })])), null, "no surface");
  assert.equal(propertyId(sold("2024-03-01", 500000, [house({ section: null })])), null, "no parcel");
  assert.equal(propertyId(sold("2024-03-01", 5000, [{ ...base, type_local: "Dépendance", nombre_lots: 0 }])), null, "an outbuilding alone, without a lot");
});

test("beyond five lots, the property is recognised by the five published and by their number", () => {
  const many = (total: number, last = "5") => [flat("1", { nombre_lots: total, lot_2: "2", lot_3: "3", lot_4: "4", lot_5: last })];
  const sale = sold("2024-03-01", 900000, many(8));
  assert.equal(propertyId(sale), propertyId(sold("2019-03-01", 700000, many(8))));
  assert.notEqual(propertyId(sale), propertyId(sold("2019-03-01", 700000, many(9))), "one more lot: another property");
  assert.notEqual(propertyId(sale), propertyId(sold("2019-03-01", 700000, many(5))), "exactly the five published");
  assert.notEqual(propertyId(sale), propertyId(sold("2019-03-01", 700000, many(8, "6"))));
  assert.match(propertyBasis(sale), /DVF ne publie pas les suivants/);
  assert.equal(propertyBasis(sold("2024-03-01", 900000, many(5))), "Mêmes lots sur les mêmes parcelles.");
});

test("a house is recognised by its parcels, its type and its surface", () => {
  const first = sold("2019-06-01", 250000, [house(), house({ nature_culture: "J" }), land({ no_plan: "12" })]);
  assert.equal(propertyId(first), "B33063000EC0012|33063000EC0058|Maison|90", "counted once though repeated for each land use, with the parcel of its garden");
  assert.equal(propertyId(sold("2024-03-01", 320000, [land({ no_plan: "12" }), house()])), propertyId(first));
  assert.notEqual(propertyId(sold("2024-03-01", 320000, [house()])), propertyId(first), "sold without the garden: not the same property");
  assert.notEqual(propertyId(sold("2024-03-01", 320000, [house({ surface_reelle_bati: 120 }), land({ no_plan: "12" })])), propertyId(first), "another surface: extended, or another house");
  assert.notEqual(propertyId(sold("2024-03-01", 320000, [house({ type_local: "Appartement" }), land({ no_plan: "12" })])), propertyId(first));
  assert.equal(propertyId(sold("2024-03-01", 320000, [house(), cellar("", { nombre_lots: 0, lot_1: null })])), "B33063000EC0058|Maison|90", "an outbuilding does not count as a building");
  assert.equal(propertyBasis(first), "Mêmes parcelles, même type de bien et même surface.");
});

test("a price can be compared when it is published and above zero, whatever the nature", () => {
  assert.equal(comparable(sold("2024-03-01", 163000, [flat("2")])), true);
  assert.equal(comparable(sold("2024-03-01", null, [flat("2")])), false);
  assert.equal(comparable(sold("2024-03-01", 0, [flat("2")])), false);
  assert.equal(comparable(sold("2024-03-01", 1, [flat("2")])), true, "a low price is a real one");
  assert.equal(comparable(sold("2024-03-01", 163000, [flat("2")], "Echange")), true);
  assert.equal(comparable(sold("2024-03-01", 163000, [flat("2")], "Expropriation")), true);
  assert.equal(comparable(sold("2024-03-01", 163000, [flat("2")], "Adjudication")), true);
  assert.equal(comparable(sold("2024-03-01", 163000, [flat("2")], "Vente en l'état futur d'achèvement")), true);
});

const changesOf = (sales: Sale[]) => Object.fromEntries([...priceChanges(sales)].map(([key, change]) => [key, [change.from.key, Math.round(change.ratio * 1000) / 1000, change.years, change.months, change.days]]));

test("a sale is compared with the sale of the same property before it", () => {
  const sales = [sold("2025-04-29", 163000, [flat("2")]), sold("2023-05-10", 140000, [flat("2")]), sold("2026-05-18", 147000, [flat("5")]), sold("2020-02-01", 100000, [flat("5")])];
  assert.deepEqual(changesOf(sales), {
    "2025-04-29/163000": ["2023-05-10/140000", 0.164, 1, 11, 19],
    "2026-05-18/147000": ["2020-02-01/100000", 0.47, 6, 3, 17],
  });
  assert.equal(plain(priceChange(priceChanges(sales).get("2025-04-29/163000")!)), "+16 % en 1 an et 11 mois");
  // The order of the sales given does not matter, and a sale given twice counts once.
  assert.deepEqual(changesOf([...sales].reverse()), changesOf(sales));
  assert.deepEqual(changesOf([...sales, sales[0]]), changesOf(sales));
  // Three sales in a row: each against the one before.
  const chain = [sold("2015-01-01", 100000, [flat("9")]), sold("2018-01-01", 120000, [flat("9")]), sold("2024-07-01", 90000, [flat("9")])];
  assert.deepEqual(changesOf(chain), { "2018-01-01/120000": ["2015-01-01/100000", 0.2, 3, 0, 0], "2024-07-01/90000": ["2018-01-01/120000", -0.25, 6, 6, 0] });
  assert.deepEqual(changesOf([sold("2024-03-01", 163000, [flat("2")])]), {}, "sold once: nothing to compare");
  assert.deepEqual(changesOf([sold("2024-03-01", 500000, [land()]), sold("2020-03-01", 400000, [land()])]), {}, "not recognised: no change");
});

test("a sale without a price is stepped over; an exchange, an expropriation and a sale off plan count like the others", () => {
  const first = sold("2016-03-01", 100000, [flat("2")]);
  const last = sold("2024-03-01", 150000, [flat("2")]);
  for (const price of [null, 0]) {
    assert.deepEqual(changesOf([first, sold("2020-03-01", price, [flat("2")]), last]), { "2024-03-01/150000": ["2016-03-01/100000", 0.5, 8, 0, 0] }, String(price));
  }
  for (const nature of ["Echange", "Expropriation", "Vente en l'état futur d'achèvement"]) {
    assert.deepEqual(changesOf([first, sold("2020-03-01", 20000, [flat("2")], nature), last]),
      { "2020-03-01/20000": ["2016-03-01/100000", -0.8, 4, 0, 0], "2024-03-01/150000": ["2020-03-01/20000", 6.5, 4, 0, 0] }, nature);
  }
  const exchange = sold("2020-03-01", 20000, [flat("2")], "Echange");
  assert.equal(plain(changeText(priceChanges([exchange, last]).get(last.key)!)), "+650 % en 4 ans (depuis 20 000 €, Échange)");
  assert.deepEqual(changesOf([sold("2020-03-01", 1, [flat("2")]), last]), { "2024-03-01/150000": ["2020-03-01/1", 149999, 4, 0, 0] }, "one euro is a price");
});

test("two sales of the same day: their gap, without saying which came first", () => {
  const first = sold("2020-03-01", 100000, [flat("2")]);
  const one = sold("2024-03-01", 150000, [flat("2")]);
  const other = sold("2024-03-01", 180000, [flat("2")]);
  const changes = priceChanges([first, one, other]);
  assert.deepEqual([...changes.values()].map((change) => [Math.round(change.ratio * 100), change.sameDay]), [[50, false], [20, true]]);
  assert.equal(plain(priceChange(changes.get(other.key)!)), "écart de 20 % le même jour");
  // Whatever the keys, the gap is the same, and with the higher price.
  const swapped = [{ ...one, key: "b" }, { ...other, key: "a" }];
  assert.equal(plain(priceChange(priceChanges(swapped).get("a")!)), "écart de 20 % le même jour");
  // The sales around that day do not depend on the keys either, and the next one names the price it starts from.
  const later = sold("2025-03-01", 198000, [flat("2")]);
  for (const day of [[one, other], swapped]) {
    const around = priceChanges([first, ...day, later]);
    assert.equal(plain(changeText(around.get(day[0].key)!)), "+50 % en 4 ans");
    assert.equal(plain(changeText(around.get(later.key)!)), "+10 % en 1 an (depuis 180 000 €)");
  }
  assert.equal(plain(priceChange({ ratio: 0.002, sameDay: true, years: 0, months: 0, days: 0 })), "écart de moins de 1 % le même jour");
  assert.equal(priceChange({ ratio: 0, sameDay: true, years: 0, months: 0, days: 0 }), "même prix le même jour");
});

test("the sales of the same property, the oldest first, the open one among them", () => {
  const open = sold("2025-04-29", 163000, [flat("2")]);
  const others = [sold("2026-05-18", 147000, [flat("5")]), sold("2023-05-10", 140000, [flat("2")]), sold("2026-06-30", 79500, [flat("2")]), open];
  assert.deepEqual(sameProperty(open, others).map((sale) => sale.key), ["2023-05-10/140000", "2025-04-29/163000", "2026-06-30/79500"]);
  assert.deepEqual(sameProperty(sold("2024-03-01", 500000, [land()]), [sold("2020-03-01", 400000, [land()])]).map((sale) => sale.key), ["2024-03-01/500000"], "not recognised: itself alone");
  assert.deepEqual(lotsOn(sold("2024-03-01", 200000, [flat("2", { lot_2: "7" }), cellar("2"), cellar("9", { no_plan: "59" })]), "33063000EC0058"), ["2", "7"]);
});

test("time between two days, by the calendar", () => {
  const time = (from: string, to: string) => { const { years, months, days } = elapsed(from, to); return [years, months, days]; };
  assert.deepEqual(time("2023-05-10", "2025-04-29"), [1, 11, 19]);
  assert.deepEqual(time("2020-01-15", "2025-05-15"), [5, 4, 0]);
  assert.deepEqual(time("2024-03-01", "2024-03-13"), [0, 0, 12]);
  assert.deepEqual(time("2024-03-01", "2024-03-01"), [0, 0, 0]);
  // Month ends: a month after the 31st is the last day of the next month.
  assert.deepEqual(time("2024-01-31", "2024-02-29"), [0, 1, 0], "leap year");
  assert.deepEqual(time("2023-01-31", "2023-02-28"), [0, 1, 0]);
  assert.deepEqual(time("2024-01-31", "2024-02-28"), [0, 0, 28], "the day before: not yet a month");
  assert.deepEqual(time("2024-01-31", "2024-03-01"), [0, 1, 1]);
  assert.deepEqual(time("2024-01-30", "2024-03-01"), [0, 1, 1]);
  assert.deepEqual(time("2023-12-31", "2024-04-30"), [0, 4, 0]);
  assert.deepEqual(time("2023-08-31", "2023-09-30"), [0, 1, 0]);
  // Leap years.
  assert.deepEqual(time("2024-02-29", "2025-02-28"), [1, 0, 0]);
  assert.deepEqual(time("2024-02-29", "2028-02-29"), [4, 0, 0]);
  assert.deepEqual(time("2023-02-28", "2024-02-29"), [1, 0, 1]);
  assert.deepEqual(time("2024-02-28", "2024-03-01"), [0, 0, 2]);
  assert.deepEqual(time("2023-02-28", "2023-03-01"), [0, 0, 1]);
  // Across a year end.
  assert.deepEqual(time("2023-11-20", "2024-01-05"), [0, 1, 16]);
  assert.deepEqual(time("2023-12-31", "2024-01-01"), [0, 0, 1]);
  assert.deepEqual(time("2025-04-29", "2023-05-10"), [0, 0, 0], "an earlier day: nothing, never a negative time");
});

test("time and changes are written in plain French, singular and plural right", () => {
  const written = (years: number, months: number, days: number) => plain(duration({ years, months, days }));
  assert.equal(written(5, 4, 12), "5 ans et 4 mois");
  assert.equal(written(1, 0, 3), "1 an");
  assert.equal(written(2, 0, 0), "2 ans");
  assert.equal(written(1, 1, 0), "1 an et 1 mois");
  assert.equal(written(0, 8, 20), "8 mois");
  assert.equal(written(0, 0, 12), "12 jours");
  assert.equal(written(0, 0, 1), "1 jour");
  const change = (ratio: number, years: number, months: number, days = 0) => priceChange({ ratio, years, months, days });
  assert.equal(plain(change(0.164, 1, 11)), "+16 % en 1 an et 11 mois");
  assert.equal(plain(change(-0.04, 0, 8)), "−4 % en 8 mois");
  assert.equal(plain(change(0, 2, 0)), "prix inchangé en 2 ans");
  assert.equal(plain(change(0.004, 2, 0)), "écart de moins de 1 % en 2 ans");
  assert.equal(plain(change(-0.004, 2, 0)), "écart de moins de 1 % en 2 ans");
  assert.equal(plain(change(12.5, 10, 0)), "+1 250 % en 10 ans");
  assert.equal(plain(change(0.25, 0, 0, 12)), "+25 % en 12 jours");
  // The same no-break spaces as the other figures of the page, and the minus sign of typography.
  assert.equal(change(-0.04, 0, 8), "\u22124\u00a0% en 8\u00a0mois");
  assert.doesNotMatch(change(0.3, 3, 0), /par an/);
});

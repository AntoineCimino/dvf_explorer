import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_FILTERS } from "../src/filters.ts";
import { chosenYear, defaultYear, readLink, writeLink, type PageState } from "../src/url-state.ts";

const state: PageState = {
  filters: { ...EMPTY_FILTERS, minPrice: "100000", localType: "Appartement" },
  year: "2024", department: "33", tab: "details", view: "split", page: 2, size: 50,
  sort: { column: "date_mutation", direction: "DESC" }, searched: true, columns: null,
  place: { insee_code: "33063", kind: "commune", label: "BORDEAUX" }, sale: null,
};

test("a bare address is the first screen, and the first screen writes nothing", () => {
  const link = readLink("");
  assert.equal(link.tab, "home");
  assert.deepEqual(link.filters, EMPTY_FILTERS);
  assert.deepEqual([link.year, link.department, link.view, link.page, link.size, link.sort, link.columns, link.place, link.sale],
    [null, null, null, null, null, null, null, null, null]);
  assert.equal(link.searched, false);
  assert.equal(writeLink({ ...state, tab: "home" }), "");
});

test("the address written for a search is the one shared links have always had", () => {
  assert.equal(writeLink(state),
    "minPrice=100000&localType=Appartement&year=2024&department=33&tab=details&view=split&size=50&page=2&sort=date_mutation&dir=DESC&searched=1"
    + "&place=33063&place_kind=commune&place_label=BORDEAUX");
  const address = writeLink({ ...state, columns: ["date_mutation", "lot_1"], sale: "abc",
    place: { insee_code: "33063", kind: "section", label: "BORDEAUX · section BY", section: "BY", address: "66 Cours de l'Argonne", latitude: 44.82, longitude: -0.57 } });
  assert.match(address, /&searched=1&cols=date_mutation%2Clot_1&place=33063&place_kind=section&place_label=BORDEAUX\+%C2%B7\+section\+BY&section=BY&place_address=66\+Cours\+de\+l%27Argonne&lat=44\.82&lon=-0\.57&sale=abc$/);
});

test("what is written is read back", () => {
  const link = readLink(`?${writeLink({ ...state, sale: "abc", columns: ["date_mutation", "lot_1"],
    place: { insee_code: "33063", kind: "section", label: "BORDEAUX · section BY", section: "BY", address: "66 Cours de l'Argonne", latitude: 44.82, longitude: -0.57 } })}`);
  assert.deepEqual(link.filters, state.filters);
  assert.equal("department" in link.filters, false, "the department is the place shown, never a filter beside it");
  assert.deepEqual([link.year, link.department, link.tab, link.view, link.page, link.size, link.searched, link.sale],
    ["2024", "33", "details", "split", 2, 50, true, "abc"]);
  assert.deepEqual(link.sort, state.sort);
  assert.deepEqual(link.columns, ["date_mutation", "lot_1"]);
  assert.deepEqual(link.place, { code: "33063", kind: "section", label: "BORDEAUX · section BY", section: "BY",
    address: "66 Cours de l'Argonne", latitude: 44.82, longitude: -0.57 });
});

test("values that cannot be used are ignored, not guessed", () => {
  const link = readLink("?tab=other&view=grid&page=-1&size=30&sort=price&dir=ASC&cols=%3Cscript%3E&lat=x&place=75056");
  assert.deepEqual([link.view, link.page, link.size, link.sort, link.columns], [null, null, null, null, null]);
  assert.equal(link.tab, "kpis", "a link with a place and no tab opened the indicators");
  assert.deepEqual(link.place, { code: "75056", kind: "commune", label: null, section: null, address: null, latitude: null, longitude: null });
  assert.equal(readLink("?page=1.5").page, null);
  assert.equal(readLink("?page=0").page, 0);
  assert.equal(readLink("?page=1e30").page, null, "a page no file can have");
  assert.equal(readLink("?page=").page, null);
  assert.deepEqual([readLink("?place=1&lat=44.8&lon=-0.57").place?.latitude, readLink("?place=1&lat=44.8&lon=-0.57").place?.longitude], [44.8, -0.57]);
  assert.deepEqual([readLink("?place=1&lat=999&lon=-0.57").place?.latitude, readLink("?place=1&lat=44.8&lon=181").place?.longitude], [null, null], "not a position on Earth");
  assert.equal(readLink("?sort=valeur_fonciere").sort?.direction, "DESC");
  assert.equal(readLink("?sort=valeur_fonciere&dir=ASC").sort?.direction, "ASC");
});

test("older links: labels instead of data values, and links without a tab", () => {
  const link = readLink(`?mutation=${encodeURIComponent("Échange")}&localType=${encodeURIComponent("Local industriel, commercial ou assimilé")}&searched=1`);
  assert.equal(link.filters.mutation, "Echange");
  assert.equal(link.filters.localType, "Local industriel. commercial ou assimilé");
  assert.equal(link.tab, "kpis");
  assert.equal(readLink("?sale=abc").tab, "kpis");
  assert.equal(readLink("?year=2024").tab, "kpis", "only a bare address is the first screen");
  assert.equal(readLink("?department=33").tab, "kpis");
  assert.equal(readLink("?minPrice=100000").tab, "kpis");
  assert.equal(readLink("?utm_source=mail").tab, "home", "a parameter the site does not know changes nothing");
});

test("every filter is a parameter of its own name", () => {
  const filled = { ...Object.fromEntries(Object.keys(EMPTY_FILTERS).map((key) => [key, "1"])), radius: "300", from: "2024-01-01", to: "2024-12-31", postalCode: "33000" } as typeof EMPTY_FILTERS;
  // A distance goes with the numbered address it is measured from.
  const located = { ...state.place!, address: "66 Cours de l'Argonne", latitude: 44.82, longitude: -0.57 };
  const written = new URLSearchParams(writeLink({ ...state, place: located, filters: filled }));
  for (const key of Object.keys(EMPTY_FILTERS) as Array<keyof typeof EMPTY_FILTERS>) assert.equal(written.get(key), filled[key], key);
  assert.deepEqual(readLink(`?${written}`).filters, filled);
  assert.equal(written.get("department"), "33", "the department shown is written once");
});

test("a filter value that no search can use is left out of the link", () => {
  const link = readLink("?minPrice=abc&maxSurface=-4&from=2024-99-99&to=2024-02-30&rooms=x&postalCode=3300&maxPrice=250000&minLand=12,5");
  assert.deepEqual(link.filters, { ...EMPTY_FILTERS, maxPrice: "250000", minLand: "12,5" });
  assert.equal(readLink("?from=2024-02-29&rooms=6&postalCode=01000").filters.from, "2024-02-29");
  assert.deepEqual([readLink("?rooms=6").filters.rooms, readLink("?postalCode=01000").filters.postalCode], ["6", "01000"]);
});

test("only the offered distances are read from a link", () => {
  const around = "place=33063&place_address=66+Cours+de+l%27Argonne&lat=44.82&lon=-0.57";
  assert.equal(readLink(`?radius=300&${around}`).filters.radius, "300");
  assert.equal(readLink(`?radius=1000&${around}`).filters.radius, "1000");
  for (const value of ["250", "999999", "abc", "-300", "300.5"]) assert.equal(readLink(`?radius=${value}&${around}`).filters.radius, "", value);
});

test("a distance is read only with the numbered address it is measured from", () => {
  // The page would otherwise show "À moins de 300 m" above sales that no distance selected.
  assert.equal(readLink("?radius=300").filters.radius, "", "no place");
  assert.equal(readLink("?radius=300&place=33063").filters.radius, "", "a commune has no position");
  assert.equal(readLink("?radius=300&place=33063&place_address=66+Cours+de+l%27Argonne&lat=44.82").filters.radius, "", "half a position");
  assert.equal(readLink("?radius=300&place=33063&place_address=66+Cours+de+l%27Argonne&lat=999&lon=-0.57").filters.radius, "", "not a position on Earth");
  assert.equal(readLink("?radius=300&place=33063&place_address=Cours+de+l%27Argonne&lat=44.82&lon=-0.57").filters.radius, "", "a street without a number is searched by its name");
  assert.equal(readLink("?radius=300&place=33063&place_address=66+Cours+de+l%27Argonne&lat=44.82&lon=-0.57").filters.address, "", "the address filter is its own parameter");
});

const published = ["2026", "2025", "2024"];
const bordeaux = "place=33063&place_kind=commune&place_label=BORDEAUX";

test("without a chosen year, a place and a department show every year, the rest the newest", () => {
  assert.equal(defaultYear(published, "details", true, "33"), "all");
  assert.equal(defaultYear(published, "kpis", true, "33"), "all", "the trend of a place covers every year");
  assert.equal(defaultYear(published, "details", false, "33"), "all");
  assert.equal(defaultYear(published, "kpis", false, "33"), "2026", "every commune over every year is too much to read unasked");
  assert.equal(defaultYear(published, "kpis", false, "all"), "2026");
  assert.equal(defaultYear(published, "details", false, "all"), "2026", "every year of the whole country is every published file");
  assert.equal(defaultYear(published, "home", false, null), "2026");
  assert.equal(defaultYear([], "home", false, null), "all");
});

test("a link keeps the year it names, and a link without one names none", () => {
  const year = (search: string) => chosenYear(readLink(search), published);
  assert.equal(year(`?year=2024&department=33&tab=details&${bordeaux}`), "2024");
  assert.equal(year("?year=2024"), "2024", "an older link without a tab opens the indicators of its year");
  assert.equal(year(`?department=33&tab=details&${bordeaux}`), null);
  assert.equal(year(`?year=1999&department=33&tab=details&${bordeaux}`), null, "a year that is not published");
  assert.equal(year(""), null);
  assert.equal(year("?year=all&department=all&tab=kpis"), "all", "every year of the indicators is shown when a link asks for it");
});

test("the year an address writes for its own page is not a choice that follows the visitor", () => {
  const year = (search: string) => chosenYear(readLink(search), published);
  // Bordeaux opens on every year and its address says so; its indicators without the place show the newest year.
  assert.equal(year(`?year=all&department=33&tab=details&${bordeaux}`), null);
  assert.equal(year("?year=all&department=33&tab=details"), null);
  assert.equal(year("?year=2026&department=all&tab=kpis"), null);
  assert.equal(year(`?year=2026&department=33&tab=details&${bordeaux}`), "2026");
});

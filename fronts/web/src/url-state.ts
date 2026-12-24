/**
 * The page address holds the whole search, so that a link shows the same sales to someone else.
 * Reading and writing it happen here, without browser code: see tests/url-state.test.ts.
 * Links shared since 2026 must keep working: never rename or drop a parameter.
 */
import { parseColumns } from "./columns.ts";
import { EMPTY_FILTERS, RADII, isDate, sqlNumber, type Filters } from "./filters.ts";
import { SORTS, currentValue, type Sort, type SortColumn } from "./sales.ts";

/** "home" is the first screen; it has no parameter, so its address stays bare. */
export type Tab = "home" | "kpis" | "details";
export type ResultsView = "split" | "list" | "map";
export const PAGE_SIZES = [25, 50, 100];

export type LinkedPlace = {
  code: string;
  kind: "commune" | "section";
  label: string | null;
  section: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
};

/** What a link asks for. `null`: the link says nothing, the caller keeps its own value. */
export type LinkState = {
  filters: Filters;
  year: string | null;
  department: string | null;
  tab: Tab;
  view: ResultsView | null;
  page: number | null;
  size: number | null;
  sort: Sort | null;
  searched: boolean;
  columns: string[] | null;
  place: LinkedPlace | null;
  sale: string | null;
};

const coordinate = (value: string | null, limit: number) => value !== null && value.trim() !== "" && Math.abs(Number(value)) <= limit ? Number(value) : null;
/** Beyond any real number of pages; a page past the end shows the last one. */
const LAST_PAGE = 1_000_000;
/** Every parameter a link can carry besides the filters. */
const PARAMETERS = ["year", "department", "tab", "view", "size", "page", "sort", "dir", "searched", "cols",
  "place", "place_kind", "place_label", "place_address", "section", "lat", "lon", "sale"];

export function readLink(search: string): LinkState {
  const params = new URLSearchParams(search);
  const filters = { ...EMPTY_FILTERS };
  // Links shared before labels were separated from data values carry the label.
  for (const key of Object.keys(EMPTY_FILTERS) as Array<keyof Filters>) filters[key] = currentValue(params.get(key) ?? "");
  // A distance outside the offered ones could ask for every parcel of a department.
  if (!RADII.includes(Number(filters.radius))) filters.radius = "";
  // A value that no search can use is left out, so that the page never shows a filter it does not apply.
  for (const key of ["minPrice", "maxPrice", "minSurface", "maxSurface", "minLand", "maxLand"] as const) if (sqlNumber(filters[key]) === "") filters[key] = "";
  for (const key of ["from", "to"] as const) if (!isDate(filters[key])) filters[key] = "";
  if (!/^\d+$/.test(filters.rooms)) filters.rooms = "";
  if (!/^\d{5}$/.test(filters.postalCode.trim())) filters.postalCode = "";
  const tab = params.get("tab");
  const view = params.get("view");
  const page = params.get("page");
  const size = Number(params.get("size"));
  const sort = params.get("sort") as SortColumn | null;
  const place = params.get("place");
  const [latitude, longitude] = [coordinate(params.get("lat"), 90), coordinate(params.get("lon"), 180)];
  // A distance is measured from a numbered address with a position: without one, the page would name a distance it does not apply.
  if (!place || latitude === null || longitude === null || !/^\d/.test(params.get("place_address") ?? "")) filters.radius = "";
  const searched = params.get("searched") === "1";
  const known = [...PARAMETERS, ...Object.keys(EMPTY_FILTERS)].some((key) => params.has(key));
  return {
    filters,
    year: params.get("year"),
    department: params.get("department"),
    // Before the first screen existed, a link without a tab opened the indicators. Only a bare address is the first screen.
    tab: tab === "details" || tab === "kpis" ? tab : known ? "kpis" : "home",
    view: view === "list" || view === "map" || view === "split" ? view : null,
    page: page !== null && page.trim() !== "" && Number.isInteger(Number(page)) && Number(page) >= 0 && Number(page) <= LAST_PAGE ? Number(page) : null,
    size: PAGE_SIZES.includes(size) ? size : null,
    sort: sort && SORTS.includes(sort) ? { column: sort, direction: params.get("dir") === "ASC" ? "ASC" : "DESC" } : null,
    searched,
    columns: parseColumns(params.get("cols")),
    place: place ? {
      code: place,
      kind: params.get("place_kind") === "section" ? "section" : "commune",
      label: params.get("place_label"),
      section: params.get("section"),
      address: params.get("place_address"),
      latitude,
      longitude,
    } : null,
    sale: params.get("sale"),
  };
}

/**
 * The year shown when none was chosen: every year for a place or a department. The newest one otherwise:
 * every year of the indicators is a table of 455,000 lines read from 21 MB of files, and every year of the
 * sales of the whole country is every published file. `years`: published years, newest first.
 */
export function defaultYear(years: string[], tab: Tab, hasPlace: boolean, department: string | null) {
  const everyYear = hasPlace || (tab !== "kpis" && department !== null && department !== "all");
  return everyYear ? "all" : years[0] ?? "all";
}

/**
 * The year a link asks for, or null when it names none that is published. The address always names a year,
 * so one that its page shows anyway was not chosen either: it does not follow the visitor to another page.
 */
export function chosenYear(link: LinkState, years: string[]) {
  const named = link.year === "all" || (link.year !== null && years.includes(link.year)) ? link.year : null;
  return named === defaultYear(years, link.tab, Boolean(link.place), link.department) ? null : named;
}

export type PageState = {
  filters: Filters;
  year: string;
  department: string;
  tab: Tab;
  view: ResultsView;
  page: number;
  size: number;
  sort: Sort;
  searched: boolean;
  columns: string[] | null; // null: default columns, not written.
  place: { insee_code: string; kind: string; label: string; section?: string; address?: string; latitude?: number; longitude?: number } | null;
  sale: string | null;
};

/** The text after "?" for a page state. Empty for the first screen. The order of parameters is kept stable. */
export function writeLink(state: PageState) {
  if (state.tab === "home") return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(state.filters)) if (value) params.set(key, value);
  params.set("year", state.year);
  params.set("department", state.department);
  params.set("tab", state.tab);
  params.set("view", state.view);
  params.set("size", String(state.size));
  params.set("page", String(state.page));
  params.set("sort", state.sort.column);
  params.set("dir", state.sort.direction);
  params.set("searched", state.searched ? "1" : "0");
  if (state.columns) params.set("cols", state.columns.join(","));
  const { place } = state;
  if (place?.insee_code) {
    params.set("place", place.insee_code);
    params.set("place_kind", place.kind);
    params.set("place_label", place.label);
    if (place.section) params.set("section", place.section);
    if (place.address) params.set("place_address", place.address);
    if (place.latitude !== undefined) params.set("lat", String(place.latitude));
    if (place.longitude !== undefined) params.set("lon", String(place.longitude));
  }
  if (state.sale) params.set("sale", state.sale);
  return params.toString();
}

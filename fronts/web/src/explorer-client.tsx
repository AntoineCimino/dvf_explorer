/** The page: what is shown, the search behind it, and the address that describes both. */
import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { defaultColumns, storeColumns, storedColumns } from "./columns.ts";
import { departmentName, departmentOfCommune, departmentOption, sortedDepartments } from "./departments.ts";
import { engineWith, getDatabase, holdsFiles, loadFiles, warmEngine } from "./engine.ts";
import { FilterBar, FilterSheet, FilterTags } from "./filters-panel.tsx";
import { DEFAULT_RADIUS, EMPTY_FILTERS, atAddressCondition, buildConditions, filterCount, isDate, quoteSql, readAddress, validateFilters, type Filters } from "./filters.ts";
import { count, distance, plural } from "./format.ts";
import { lotsOn, mainParcel } from "./history.ts";
import { Icon } from "./icons.tsx";
import { Indicators } from "./indicators.tsx";
import { Method } from "./method.tsx";
import { listPlaces, matchPlaces, type ListedCommune } from "./places.ts";
import { NOT_PUBLISHED, fetchJson, firstDay, firstPositionDay, positionsSince, publishedPeriod, salesSince, yearLabel, type ExportData, type Kpi, type Manifest, type Place } from "./published.ts";
import { Empty, ListSkeleton, SelectionFigures, SortSelect, ViewSwitch } from "./results.tsx";
import { SaleMap, type MapSales } from "./sale-map.tsx";
import { AddressSales, ColumnPicker, Pager, ParcelSales, SaleDetail, SaleList, SaleTable, SaleWaiting, type SaleHistory } from "./sale-views.tsx";
import {
  SALE_FIELD_LABELS, addressSalesSql, figuresSql, groupSales, linkedSaleSql, metresBetween, nearParcelsSql, pagePins, pageRowsSql, pageSql, parcelSalesSql, pinsSql, placeName, postcode, rowsSql,
  toFigures, toPins, toYearly, yearlyFiguresSql, type Conditions, type KindFigures, type PageKey, type Pin, type Row, type Sale, type Sort, type YearFigures,
} from "./sales.ts";
import { SearchBox, type Suggestion } from "./search-box.tsx";
import { chooseTheme, deviceTheme, storedTheme, type Theme } from "./theme.ts";
import { Boundary, ErrorNote, Note, Select, Sheet, useWide } from "./ui.tsx";
import { chosenYear, defaultYear, readLink, writeLink, type LinkedPlace, type ResultsView, type Tab } from "./url-state.ts";
import { namedCommunes } from "./year-files.ts";

const BASE = import.meta.env.BASE_URL;
const DATA = `${BASE}data`;
// The portal is the root of the host that serves this page under /dvf/; on a hostname of its own there is none.
const BEHIND_PORTAL = window.location.pathname.startsWith("/dvf/");
const DVF_SOURCE = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres";
const POSITIONS_SOURCE = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees";
const EXPORT_LIMIT = 100_000;
const EXAMPLES = ["Bordeaux", "69003", "66 cours de l’Argonne, Bordeaux"];
const SEARCH_FAILED = "La recherche n’a pas abouti. Vérifiez votre connexion, puis réessayez.";
const PLACE_NOT_READ = "Le lieu de ce lien n’a pas pu être retrouvé : certaines données ne se sont pas chargées.";

/** What the current page was built from, so that the figures and the export use exactly the same search. */
type Search = {
  key: string; // Changes with the search, not with the page.
  year: string; // The year and the place searched: the title and the file name of the results must not follow a choice still being read.
  file: string;
  department: string; // The only department read, or "all".
  files: string[]; // The published files the engine holds for one department; none for the whole country, read at their address.
  source: string;
  geography: string; // The positions of the parcels: for one department, those of every year.
  // Every published file of the department, and its sales of every year as one table: the history of a parcel or of an
  // address is not cut by the search. Read only when it is asked for. None for the whole country.
  every: { files: string[]; source: string } | null;
  // A numbered address searched by distance: its own sales are listed above those around it.
  at: { address: string; insee: string; latitude: number; longitude: number } | null;
  years: string[]; // The published years the search covers, the oldest first.
  conditions: Conditions;
  narrow: boolean; // One department or less: the figures of the whole selection are computed.
  marketOnly: boolean; // No nature was chosen: exchanges and expropriations stay out of the medians.
  near: { radius: number } | null; // Sales found by distance, from the positions of every year.
  street: boolean; // A distance was asked where no parcel has a position: the street was searched.
  early: boolean; // Some days searched come before the first published position.
};

/** The engine for the queries that follow a search (figures, pins, one sale, the file to download), with its files. */
const engineOf = (search: Search) => search.narrow ? engineWith(search.department, search.files) : getDatabase();

/** Files the engine holds, as one table. */
const readFiles = (names: string[]) => names.length ? `read_parquet([${names.map((name) => `'${quoteSql(name)}'`).join(",")}], union_by_name=true)` : "";
/** The year of a published file: "details/2025/version=1/33.parquet". */
const yearOfFile = (path: string) => /(\d{4})/.exec(path)?.[1] ?? "";
/** The history of a place is read whatever the search. */
const NO_CONDITIONS: Conditions = { sale: [], row: [], totals: [] };
/** A sale key, as the page writes it in a link since sales are grouped. The keys of older links are twice as long. */
const isSaleKey = (value: string) => /^[0-9a-f]{32}$/.test(value);
/** Metres around the point of an address where its sales are looked for when DVF writes its street another way. */
const ADDRESS_RADIUS = 100;

/** The sales named by a query of keys, read whatever the search, with their number before the limit of that query. */
async function readHistory(connection: AsyncDuckDBConnection, source: string, geography: string, keysSql: string) {
  const keys = (await connection.query(keysSql)).toArray().map((row) => row.toJSON() as PageKey);
  if (!keys.length) return { sales: [], total: 0 };
  const rows = await connection.query(pageRowsSql(source, geography, NO_CONDITIONS, keys));
  return { sales: groupSales(rows.toArray().map(toRow), keys.map((key) => key.sale_key)), total: Number(keys[0].total) };
}

type Located = Place & { latitude: number; longitude: number };
/** What a commune or a section is, whatever the year that names it. */
const placeKey = (place: Place) => `${place.kind}:${place.insee_code}:${place.section ?? ""}`;

/** The place named by a link, among the places read so far: the exact section, or the commune. */
function listedPlace(places: Place[], wanted: LinkedPlace) {
  const section = wanted.section ?? undefined;
  return places.find((item) => item.insee_code === wanted.code && item.kind === wanted.kind && (wanted.kind !== "section" || item.section === section))
    ?? (wanted.kind === "section" ? undefined : places.find((item) => item.insee_code === wanted.code && item.kind === "commune"));
}

/**
 * An address found by the address service carries all the page needs: its commune may have no published
 * sale, or the lists of places may not have been read. Its department comes from its code, not from the link.
 */
function placeOfLink(wanted: LinkedPlace, manifest: Manifest | null): Place | undefined {
  const department = departmentOfCommune(wanted.code);
  const usable = wanted.kind === "commune" && wanted.latitude !== null && wanted.longitude !== null && /^\d[\dAB]\d{3}$/.test(wanted.code) && Boolean(manifest?.departments[department]);
  return usable ? { label: wanted.label ?? `Commune ${wanted.code}`, kind: "commune", insee_code: wanted.code, department } : undefined;
}
const hasPoint = (place: Place | null): place is Located => place?.latitude !== undefined && place.longitude !== undefined;
/** A numbered address found by the address service: its sales can be searched by distance. */
const isLocated = (place: Place | null): place is Located => hasPoint(place) && /^\d/.test(place.address ?? "");

/** DuckDB returns dates as milliseconds; the page and the CSV use YYYY-MM-DD. */
function toRow(row: { toJSON: () => unknown }): Row {
  const record = row.toJSON() as Row;
  if (typeof record.date_mutation === "number") record.date_mutation = new Date(record.date_mutation).toISOString().slice(0, 10);
  return record;
}

function csvCell(value: unknown) {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export default function ExplorerClient() {
  const wide = useWide();
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [kpisByYear, setKpisByYear] = useState<Record<string, ExportData>>({});
  const [trends, setTrends] = useState<Record<string, ExportData>>({}); // By department: every year of its communes.
  const [placeList, setPlaceList] = useState<Place[] | null>(null); // Every place of every year. None until it is read.
  const [failedFiles, setFailedFiles] = useState<string[]>([]); // The files whose last reading failed.
  const requestedFiles = useRef(new Set<string>());
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [loadMessage, setLoadMessage] = useState("");
  const [query, setQuery] = useState("");
  const [searchMessage, setSearchMessage] = useState("");
  const [place, setPlace] = useState<Place | null>(null);
  const [placeRestoreMessage, setPlaceRestoreMessage] = useState("");
  const [placeRestorePending, setPlaceRestorePending] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null); // The year chosen in the list or named by the link. None: the one its page shows by default.
  const [department, setDepartment] = useState("all");
  // Read at once, so that a link to the sales never shows the first screen for an instant.
  const [tab, setTab] = useState<Tab>(() => readLink(window.location.search).tab);
  const [resultsView, setResultsView] = useState<ResultsView>("split");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filterProblem, setFilterProblem] = useState("");
  const [sales, setSales] = useState<Sale[]>([]);
  const [search, setSearch] = useState<Search | null>(null);
  const [figures, setFigures] = useState<{ key: string; rows: KindFigures[] | null } | null>(null);
  const [yearly, setYearly] = useState<{ key: string; rows: YearFigures[] } | null>(null);
  const [parcelSales, setParcelSales] = useState<{ key: string; history: SaleHistory } | null>(null); // The other sales of the parcel of the open sale.
  const [parcelTurn, setParcelTurn] = useState(0); // Changes with "Réessayer".
  const [addressSales, setAddressSales] = useState<{ key: string; history: SaleHistory } | null>(null); // The sales at the searched address, every year.
  const [addressAsked, setAddressAsked] = useState<{ key: string; turn: number } | null>(null); // The visitor asked for them: "Afficher", "Réessayer".
  const [heldTurn, setHeldTurn] = useState(0); // Changes when the page has read more files of the department.
  const [pins, setPins] = useState<{ key: string; found: ReturnType<typeof toPins> | null } | null>(null);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null); // The files of a department, while they are read.
  const [columns, setColumns] = useState<string[] | null>(null); // null: default columns
  const [hasSearched, setHasSearched] = useState(false);
  const [searchRevision, setSearchRevision] = useState(0);
  const [searchWaiting, setSearchWaiting] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [methodOpen, setMethodOpen] = useState(false);
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [pinRead, setPinRead] = useState<{ pin: Pin; failed: boolean } | null>(null); // The sale of a pin, while it is read.
  const [saleRestoreMessage, setSaleRestoreMessage] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [sort, setSort] = useState<Sort>({ column: "date_mutation", direction: "DESC" });
  const [resultCount, setResultCount] = useState<number | null>(null);
  const [querying, setQuerying] = useState(false);
  const [duckError, setDuckError] = useState("");
  const [banPlaces, setBanPlaces] = useState<Place[]>([]);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [navigationRevision, setNavigationRevision] = useState(0);
  const [theme, setTheme] = useState<Theme>(() => storedTheme() ?? deviceTheme());
  const popNavigationRef = useRef(true); // The next address change replaces the history entry, as on arrival.
  const requestRef = useRef(0); // Only the last request may change the page.
  const geocodeRef = useRef(0); // Only the last answer of the address service is used.
  // The first page shown while the older years are still being read: its list, and the search that will complete it.
  const early = useRef<{ request: number; sales: Sale[] | null }>({ request: -1, sales: null });
  const [earlySales, setEarlySales] = useState<Sale[] | null>(null);
  const completing = earlySales !== null && sales === earlySales; // Any other list ends it.
  const pinRef = useRef(0); // Only the last pin opened may show its sale.
  const opened = useRef<{ key: string; sales: Map<string, Sale> }>({ key: "", sales: new Map() }); // The sales read from a pin, for the search shown.
  const restoredQueryRan = useRef(false);
  const listScroll = useRef<number | null>(null); // Where the list was when a sale covered it.
  const saleWasOpen = useRef(false);
  const panelWasOpen = useRef(false);
  const shown = useRef<{ link: string; sales: Sale[]; years: string[] }>({ link: "", sales: [], years: [] });
  const availableYears = useMemo(() => Object.keys(manifest?.kpi_files ?? {}).sort((a, b) => Number(b) - Number(a)), [manifest]);
  // Without a chosen year, the one that suits what is shown: it follows the place and the tab. Empty until both the link and the published years are read.
  const year = manifest && urlHydrated ? chosen ?? defaultYear(availableYears, tab, Boolean(place) || placeRestorePending, place?.department ?? department) : "";
  // A place shows its own years, which come in one file; the table of communes, those of the year shown.
  const trend = place ? trends[place.department] : undefined;
  const kpis = useMemo<ExportData>(() => {
    if (place) return trend ?? {};
    const bundles = Object.keys(kpisByYear).sort((a, b) => Number(b) - Number(a)).map((item) => kpisByYear[item]);
    return {
      national: bundles.flatMap((bundle) => bundle.national ?? []),
      communes: bundles.flatMap((bundle) => bundle.communes ?? []),
    };
  }, [kpisByYear, place, trend]);
  const places = useMemo(() => placeList ?? [], [placeList]);
  const yearLoaded = place ? Boolean(trend) : year === "all" ? availableYears.every((item) => kpisByYear[item]) : Boolean(kpisByYear[year]);
  // The figures the page shows now. A department that is not published is named all the same, to be told as a failure.
  const figureFiles = useMemo(() => tab !== "kpis" ? [] : place ? [manifest?.trends?.[place.department] ?? `trends/${place.department}`]
    : (year === "all" ? availableYears : [year]).map((item) => manifest?.kpi_files?.[item] ?? `kpis/${item}`), [availableYears, manifest, place, tab, year]);
  const placesFailed = failedFiles.includes(manifest?.places ?? "places");
  const figuresFailed = figureFiles.some((path) => failedFiles.includes(path));
  const yearFilesError = placesFailed || figuresFailed ? "Certaines données n’ont pas pu être chargées. Rechargez la page pour réessayer." : "";
  // Read, or known not to come: an address is then taken from its link, and a search answered without the list.
  const placesSettled = placeList !== null || placesFailed || loadState === "error" || loadState === "empty";
  const cancelRequest = useCallback(() => { requestRef.current += 1; setQuerying(false); setReading(null); }, []);
  const cancelPin = useCallback(() => { pinRef.current += 1; setPinRead(null); }, []);

  /* ---------- The page address ---------- */

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const link = readLink(window.location.search);
      if (link.tab !== "kpis" && (link.searched || link.place)) warmEngine(); // Sales will be searched: the engine starts while the published files are read.
      setPlaceRestorePending(Boolean(link.place));
      if (link.department) setDepartment(link.department);
      setTab(link.tab);
      setHasSearched(link.searched);
      if (link.view) setResultsView(link.view);
      if (link.page !== null) setPage(link.page);
      if (link.size) setPageSize(link.size);
      if (link.sort) setSort(link.sort);
      setColumns(link.columns ?? storedColumns());
      setFilters(link.filters);
      setAppliedFilters(link.filters);
      setUrlHydrated(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!urlHydrated || !manifest || !year) return;
    const currentUrl = new URLSearchParams(window.location.search);
    // The place of a link that is being looked up, or could not be: the address is left as it came.
    if (currentUrl.get("place") && !place && (placeRestorePending || placeRestoreMessage)) return;
    const state = { filters: appliedFilters, year, department, tab, view: resultsView, page, size: pageSize, sort, searched: hasSearched, columns, place };
    const search = writeLink({ ...state, sale: selectedSale ? selectedSale.key : currentUrl.get("sale") });
    const next = search ? `?${search}` : "";
    if (window.location.search !== next) {
      if (popNavigationRef.current) window.history.replaceState(null, "", `${window.location.pathname}${next}`);
      else window.history.pushState(null, "", `${window.location.pathname}${next}`);
    }
    popNavigationRef.current = false;
    shown.current = { link: writeLink({ ...state, sale: null }), sales, years: availableYears };
  }, [appliedFilters, availableYears, columns, department, hasSearched, page, pageSize, place, placeRestoreMessage, placeRestorePending, resultsView, sales, selectedSale, sort, tab, urlHydrated, year, manifest]);

  useEffect(() => {
    const restore = () => {
      popNavigationRef.current = true;
      cancelPin();
      const params = new URLSearchParams(window.location.search);
      const wantedSale = params.get("sale");
      params.delete("sale");
      // A sale opened from its pin is not in the list: it is kept apart, for the search shown.
      const openSale = wantedSale ? shown.current.sales.find((sale) => sale.key === wantedSale) ?? opened.current.sales.get(wantedSale) : undefined;
      if (params.toString() === shown.current.link && shown.current.sales.length && (!wantedSale || openSale)) {
        // Only the open sale differs: the list stays as it is.
        setSelectedSale(openSale ?? null);
        setSaleRestoreMessage("");
        // The address already says what is shown. Without this, when nothing changes on the page (a sale
        // opened then closed), the next choice of the visitor would replace this entry instead of adding one.
        popNavigationRef.current = false;
        return; // What is being read for this address goes on: nothing would start it again.
      }
      cancelRequest();
      const link = readLink(window.location.search);
      const years = shown.current.years;
      // The list that was shown is given up. Left here, it would be taken for the list of the address reached
      // next, when the address of this entry cannot be shown (a place that is not found) and is never recorded.
      shown.current = { link: "", sales: [], years };
      setFilters(link.filters);
      setAppliedFilters(link.filters);
      setFilterProblem("");
      setChosen(chosenYear(link, years));
      setDepartment(link.department ?? "all");
      setTab(link.tab);
      if (link.view) setResultsView(link.view);
      setPage(link.page ?? 0);
      if (link.size) setPageSize(link.size);
      if (link.sort) setSort(link.sort);
      setColumns(link.columns ?? storedColumns());
      setSales([]);
      setResultCount(null);
      setPlace(null);
      setQuery("");
      setPlaceRestoreMessage("");
      setPlaceRestorePending(Boolean(link.place));
      setNavigationRevision((value) => value + 1);
      setSelectedSale(null);
      setSaleRestoreMessage("");
      setSearch(null);
      setDuckError("");
      setHasSearched(link.searched);
      restoredQueryRan.current = false;
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [cancelPin, cancelRequest]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const wanted = readLink(window.location.search).place;
      if (!wanted) {
        setPlaceRestorePending(false);
        return;
      }
      if (place) return;
      const section = wanted.section ?? undefined;
      // The published place first: it knows its postal code. Once the list is read, an address is taken from its link.
      const fallback = listedPlace(places, wanted) ?? (placesSettled ? placeOfLink(wanted, manifest) : undefined);
      if (fallback) {
        const restored = {
          ...fallback,
          label: wanted.label ?? fallback.label,
          section: section ?? fallback.section,
          address: wanted.address ?? undefined,
          latitude: wanted.latitude ?? fallback.latitude,
          longitude: wanted.longitude ?? fallback.longitude,
        };
        setPlace(restored);
        setDepartment(restored.department); // The place decides, should a link name another department.
        setQuery(placeName(restored.label));
        setPlaceRestorePending(false);
        setPlaceRestoreMessage("");
      } else if (placeList) {
        setPlaceRestorePending(false);
        setPlaceRestoreMessage(wanted.kind === "section"
          ? `La section ${section ?? "demandée"} n’existe pas dans les données publiées. Les ventes de la commune entière ne sont pas affichées à sa place.`
          : "La commune demandée n’existe pas dans les données publiées.");
      } else if (placesFailed) {
        // Not "does not exist": a file is missing. The address keeps the place, so that reloading finds it.
        setPlaceRestorePending(false);
        setPlaceRestoreMessage(PLACE_NOT_READ);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [manifest, navigationRevision, placeList, places, place, placesFailed, placesSettled]);

  /* ---------- Published files ---------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const nextManifest = await fetchJson<Manifest>(`${DATA}/manifest.json`);
        if (cancelled) return;
        const published = Object.keys(nextManifest.kpi_files ?? {}).sort((a, b) => Number(b) - Number(a));
        setManifest(nextManifest);
        setChosen(chosenYear(readLink(window.location.search), published));
        setLoadState("ready");
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : "";
        setLoadMessage(message === NOT_PUBLISHED ? message : "Les données n’ont pas pu être chargées. Rechargez la page pour réessayer.");
        setLoadState(message === NOT_PUBLISHED ? "empty" : "error");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const national = useMemo(() => {
    if (!yearLoaded) return undefined; // Never show a total over part of the years.
    if (year !== "all") return kpis.national?.find((item) => String(item.year) === year);
    const rows = kpis.national ?? [];
    if (!rows.length) return undefined;
    return { ...rows[0], year: 0, transaction_count: rows.reduce((total, row) => total + row.transaction_count, 0), median_price: null, median_price_per_m2: null, median_surface: null };
  }, [kpis.national, year, yearLoaded]);
  const communeRows = useMemo(() => {
    if (place) return []; // A place shows its own years instead of the table of communes.
    return year === "all" ? (kpis.communes ?? []) : (kpis.communes ?? []).filter((item) => String(item.year) === year);
  }, [kpis.communes, place, year]);
  const placeHistory = useMemo(() => place
    ? (kpis.communes ?? []).filter((item) => item.insee_code === place.insee_code).sort((left, right) => left.year - right.year)
    : [], [kpis.communes, place]);

  const matches = useMemo(() => matchPlaces(places, query), [places, query]);

  useEffect(() => {
    if (!manifest || !year) return;
    const read = async <T,>(path: string, save: (value: T) => void) => {
      if (requestedFiles.current.has(path)) return;
      requestedFiles.current.add(path);
      try {
        save(await fetchJson<T>(`${DATA}/${path}`));
        setFailedFiles((current) => current.includes(path) ? current.filter((item) => item !== path) : current);
      } catch (error) {
        console.error(error);
        requestedFiles.current.delete(path); // The next choice of year or place tries again.
        setFailedFiles((current) => current.includes(path) ? current : [...current, path]);
      }
    };
    const named = (value: ExportData): ExportData => ({ ...value, communes: namedCommunes(value.communes) });
    void read<{ communes: ListedCommune[] }>(manifest.places ?? "places", (value) => setPlaceList(listPlaces(value.communes)));
    // The indicators are read when their tab is shown, not with the sales.
    if (tab !== "kpis" || placeRestorePending) return;
    figureFiles.forEach((path, index) => void read<ExportData>(path, (value) => {
      if (place) setTrends((current) => ({ ...current, [place.department]: named(value) }));
      else setKpisByYear((current) => ({ ...current, [year === "all" ? availableYears[index] : year]: named(value) }));
    }));
  }, [availableYears, figureFiles, manifest, place, placeRestorePending, tab, year]);

  /* ---------- The search for sales ---------- */

  const runDetailsQuery = useCallback(async (
    nextPage: number,
    nextFilters: Filters,
    nextSort = sort,
    nextPageSize = pageSize,
    fromLink = false,
  ) => {
    if (!manifest) return;
    const wantedSale = fromLink ? new URLSearchParams(window.location.search).get("sale") : null;
    if (!fromLink) {
      // A new search, page or order closes the open sale and forgets its link.
      const url = new URL(window.location.href);
      url.searchParams.delete("sale");
      window.history.replaceState(null, "", url);
      setSelectedSale(null);
    }
    cancelPin();
    restoredQueryRan.current = true;
    setHasSearched(true);
    const scopedDepartment = place?.department ?? department;
    const selectedDepartments = scopedDepartment === "all"
      ? Object.keys(manifest.departments)
      : [scopedDepartment];
    const narrow = selectedDepartments.length === 1;
    const sources = selectedDepartments.flatMap((code) => {
      const details = manifest.departments[code]?.details;
      return typeof details === "string" ? [details] : year === "all"
        ? Object.values(details ?? {})
        : [details?.[year]].filter((item): item is string => Boolean(item));
    });
    const selectedYears = year === "all" ? Object.keys(manifest.snapshots ?? {}) : [year];
    const positionFiles = (years: string[]) => [...new Set(years.flatMap((sourceYear) =>
      selectedDepartments.flatMap((code) => {
        const path = manifest.geography?.[sourceYear]?.details?.[code];
        return path ? [path] : [];
      }),
    ))];
    const geographySources = positionFiles(selectedYears);
    // A parcel does not move from one year to the next: the sales of one department are placed with the positions of every year.
    const everyPosition = narrow ? positionFiles(Object.keys(manifest.geography ?? {})) : geographySources;
    // Every year of the department: read for the history of a parcel or of an address, not for the search.
    const published = narrow ? manifest.departments[scopedDepartment]?.details : undefined;
    const everySale = !published ? [] : typeof published === "string" ? [published] : Object.values(published);
    // The most recent years travel first: they hold the first page of the default order.
    const newestSales = [...sources].sort((left, right) => yearOfFile(right).localeCompare(yearOfFile(left)));
    const everyFile = [...new Set([...sources, ...everyPosition, ...everySale])];
    const coveredYears = (year !== "all" ? [year] : published && typeof published !== "string" ? Object.keys(published) : availableYears)
      .filter((item) => !(isDate(nextFilters.from) && item < nextFilters.from.slice(0, 4)) && !(isDate(nextFilters.to) && item > nextFilters.to.slice(0, 4))).sort();
    if (!sources.length) {
      cancelRequest();
      setSales([]);
      setSearch(null);
      setResultCount(null);
      setSelectedSale(null);
      setDuckError("Aucune vente n’est publiée pour ce département et cette année.");
      return;
    }
    const request = ++requestRef.current;
    const outdated = () => request !== requestRef.current;
    setQuerying(true);
    setDuckError("");
    setReading(null);
    // A first page left incomplete by the search before is not the list of this one.
    const incomplete = early.current.sales;
    early.current = { request: -1, sales: null };
    if (incomplete) setSales((current) => current === incomplete ? [] : current);
    // Around a located address, the sales are those of the parcels within the distance. Their positions are those of
    // every year: a sale older than the first positions is found once its parcel has been sold again.
    const radius = isLocated(place) ? Number(nextFilters.radius) : 0;
    let around: Promise<string[] | null> | null = null;
    const parcelsAround = (connection: AsyncDuckDBConnection, geography: string) => around ??= (async () => {
      if (!(radius > 0) || !isLocated(place) || !geography) return null;
      const parcels = await connection.query(nearParcelsSql(geography, place.latitude, place.longitude, radius));
      return parcels.toArray().map((row) => String((row.toJSON() as Row).parcel_key));
    })();
    const conditionsOf = (nearParcels: string[] | null) => buildConditions(nextFilters, { place, department: scopedDepartment, year }, nearParcels, radius > 0 && !nearParcels);
    let complete = false;
    /*
     * Every year, the most recent sales first: the first page is known as soon as the newest years hold that many
     * sales, since a yearly file holds the sales of its year only. It is shown then, without the number of sales,
     * the figures or the pins, which are never those of a part of the years.
     */
    const showFirstPage = async () => {
      const needed = radius > 0 ? everyPosition : [];
      for (let read = 1; read < newestSales.length; read += 1) {
        if (outdated() || complete) return; // Asked before each reading: another department may have been chosen.
        await loadFiles(scopedDepartment, [...needed, ...newestSales.slice(0, read)]);
        while (read < newestSales.length && holdsFiles(scopedDepartment, [newestSales[read]])) read += 1;
        if (outdated() || complete || read === newestSales.length) return;
        const connection = await (await getDatabase()).connect();
        try {
          const source = readFiles(newestSales.slice(0, read));
          // Without the positions, the list is the same: only the map needs them.
          const geography = holdsFiles(scopedDepartment, everyPosition) ? readFiles(everyPosition) : "";
          const conditions = conditionsOf(await parcelsAround(connection, geography));
          const keys = (await connection.query(pageSql(source, conditions, nextSort, nextPageSize))).toArray().map((row) => row.toJSON() as PageKey);
          if (keys.length < nextPageSize) continue; // Older sales would complete the page.
          const rows = await connection.query(pageRowsSql(source, geography, conditions, keys));
          if (outdated() || complete) return;
          const first = groupSales(rows.toArray().map(toRow), keys.map((key) => key.sale_key));
          early.current = { request, sales: first };
          setEarlySales(first);
          setSales(first);
          setSelectedSale((current) => current && (first.find((sale) => sale.key === current.key) ?? current));
          setPage(0);
          setSearch(null);
          setResultCount(null);
          return;
        } finally { await connection.close(); }
      }
    };
    try {
      let database: Awaited<ReturnType<typeof getDatabase>>;
      let fileNames = sources;
      let positionNames = everyPosition;
      if (narrow) {
        // One department: its files are read once, several at a time, and stay with the engine for the next searches.
        let travelling = true;
        try {
          // Around an address, nothing is found without the positions: they travel right after the newest year.
          const order = radius > 0 ? [newestSales[0], ...everyPosition, ...newestSales.slice(1)] : [...newestSales, ...everyPosition];
          const reading = Promise.all([getDatabase(), loadFiles(scopedDepartment, order,
            (done, total) => { if (travelling && !outdated()) setReading({ done, total }); })]);
          // A failure there is that of the whole reading, which reports it.
          if (nextPage === 0 && !wantedSale && nextSort.column === "date_mutation" && nextSort.direction === "DESC") void showFirstPage().catch(() => undefined);
          [database] = await reading;
        } finally { travelling = false; }
        if (outdated()) return;
        setReading(null);
      } else {
        // The whole country: too many files to keep, the engine reads them at their address for each query.
        const duckdb = await import("@duckdb/duckdb-wasm");
        const engine = await getDatabase();
        database = engine;
        const register = (name: string, path: string) => engine.registerFileURL(name, new URL(`${DATA}/${path}`, window.location.origin).toString(), duckdb.DuckDBDataProtocol.HTTP, false);
        fileNames = sources.map((source, index) => `dvf-${year}-${index}-${source.split("/").at(-1) ?? "data"}`);
        positionNames = geographySources.map((source, index) => `dvf-geo-${year}-${index}-${source.split("/").at(-1) ?? "data"}`);
        await Promise.all([...sources.map((source, index) => register(fileNames[index], source)), ...geographySources.map((source, index) => register(positionNames[index], source))]);
      }
      const connection = await database.connect();
      try {
        const source = readFiles(fileNames);
        const geography = readFiles(positionNames);
        const firstYear = year === "all" ? availableYears.at(-1) ?? "" : year;
        const nearParcels = await parcelsAround(connection, geography);
        const near: Search["near"] = nearParcels ? { radius } : null;
        const street = radius > 0 && !nearParcels;
        const conditions = conditionsOf(nearParcels);
        // The first day searched: that of the first year, or a later one asked by a filter.
        const firstSearched = [firstDay(manifest, firstYear), isDate(nextFilters.from) ? nextFilters.from : ""].sort().at(-1) ?? "";
        const nextSearch: Search = {
          key: JSON.stringify([fileNames, conditions]), year, file: `dvf-${place?.insee_code ?? scopedDepartment}-${year}.csv`, department: scopedDepartment,
          files: narrow ? [...sources, ...everyPosition] : [], source, geography, every: narrow ? { files: everyFile, source: readFiles(everySale) } : null,
          at: narrow && radius > 0 && isLocated(place) && readAddress(place.address ?? "")
            ? { address: place.address ?? "", insee: place.insee_code, latitude: place.latitude, longitude: place.longitude } : null,
          years: narrow ? coveredYears : [],
          conditions, narrow, marketOnly: !nextFilters.mutation, near, street, early: firstSearched < firstPositionDay(manifest),
        };

        const load = async (keys: PageKey[]) => {
          if (!keys.length) return [];
          const rows = await connection.query(pageRowsSql(source, geography, conditions, keys));
          return groupSales(rows.toArray().map(toRow), keys.map((key) => key.sale_key));
        };
        const keys = async (wantedPage: number, size = nextPageSize) => (await connection.query(
          pageSql(source, conditions, nextSort, size, wantedPage * nextPageSize))).toArray().map((row) => row.toJSON() as PageKey);
        let shownPage = nextPage;
        let records = await keys(nextPage);
        if (!records.length && nextPage > 0) {
          // The link points past the end: pages used to count source rows. Show the last page.
          const [first] = await keys(0, 1);
          if (first) {
            shownPage = Math.ceil(Number(first.total) / nextPageSize) - 1;
            records = await keys(shownPage);
          }
        }
        const nextSales = await load(records);
        let restoredSale = wantedSale
          ? nextSales.find((sale) => sale.key === wantedSale
            || sale.rows.some((row) => row.source_row_key === wantedSale || row.mutation_key === wantedSale))
          : undefined;
        if (wantedSale && !restoredSale && narrow) {
          // Not on this page: a sale opened from its pin, or an older link, whose pages counted source rows.
          const find = async (older: boolean) => (await connection.query(linkedSaleSql(source, conditions, wantedSale, older))).toArray().map((row) => row.toJSON() as PageKey);
          let linked = await find(false);
          // Links shared before sales were grouped name one published row: every row is then compared, which is slow.
          // Their keys are twice as long as the key of a sale, which is not looked for that way.
          if (!linked.length && !isSaleKey(wantedSale)) linked = await find(true);
          const [sale] = await load(linked);
          restoredSale = sale;
          if (sale) nextSales.unshift(sale);
        }
        // A sale opened from the history of a parcel or of an address may be of another year, or outside the filters: it is
        // looked for in every year of its department, whatever the search, and opens over the list without joining it.
        let outside: Sale | undefined;
        let unread = false;
        if (outdated()) return; // Before any other reading: it would take the engine back from the department chosen since.
        if (wantedSale && !restoredSale && narrow && isSaleKey(wantedSale)) {
          try {
            await loadFiles(scopedDepartment, everyFile, (done, total) => { if (!outdated()) setReading({ done, total }); });
            if (outdated()) return;
            const everywhere = readFiles(everySale);
            [outside] = (await readHistory(connection, everywhere, geography, linkedSaleSql(everywhere, NO_CONDITIONS, wantedSale))).sales;
          } catch (error) {
            if (outdated()) return;
            console.error(error);
            unread = true; // The list is read: it is shown without that sale.
          }
          if (outdated()) return;
          setReading(null);
        }
        if (outdated()) return;
        // A correction by the page (an older sale key, a page past the end) replaces the history entry:
        // added to it, "back" would return to the address that gets corrected again.
        if ((restoredSale && restoredSale.key !== wantedSale) || shownPage !== nextPage) popNavigationRef.current = true;
        if (opened.current.key !== nextSearch.key) opened.current = { key: nextSearch.key, sales: new Map() };
        if (outside) opened.current.sales.set(outside.key, outside);
        complete = true;
        const firstPage = early.current.request === request;
        early.current = { request: -1, sales: null };
        setSearch(nextSearch);
        setResultCount(records.length ? Number(records[0].total) : 0);
        setSales(nextSales);
        setPage(shownPage);
        // A sale opened from the first page stays open, now with its position.
        setSelectedSale((current) => {
          if (restoredSale || outside || !firstPage || !current) return restoredSale ?? outside ?? null;
          const listed = nextSales.find((sale) => sale.key === current.key);
          if (!listed) opened.current.sales.set(current.key, current); // Opened from the list before: kept apart, for back and forward.
          return listed ?? current;
        });
        setSaleRestoreMessage(wantedSale && !restoredSale && !outside
          ? !narrow
            ? "La vente liée n’est pas sur cette page, et la zone est trop large pour la rechercher. Choisissez son département ou sa commune."
            : unread ? "La vente liée n’a pas pu être lue. Rechargez la page pour réessayer."
            : "La vente liée n’est pas dans cette sélection. Modifiez les filtres, ou oubliez ce lien."
          : "");
      } finally {
        await connection.close();
      }
    } catch (error) {
      complete = true;
      if (!outdated()) {
        early.current = { request: -1, sales: null };
        console.error(error); // The message of the engine is for whoever looks into it, not for the visitor.
        // Results of the search before must not stay under the year or the filters just chosen.
        setSales([]);
        setSearch(null);
        setResultCount(null);
        setSelectedSale(null);
        setReading(null);
        setDuckError(SEARCH_FAILED);
      }
    } finally {
      if (!outdated()) setQuerying(false);
    }
  }, [availableYears, cancelPin, cancelRequest, department, manifest, pageSize, place, sort, year]);

  // Runs the search described by the page address: on arrival, after back or forward, and when a choice
  // (a place, a year) must first reach the state.
  useEffect(() => {
    // Under "Indicateurs", the sales wait for their tab: their year may be another one, and their files are heavy.
    if (!hasSearched || !urlHydrated || !manifest || restoredQueryRan.current || tab === "kpis") return;
    const requestedPlace = new URLSearchParams(window.location.search).get("place");
    if (requestedPlace && !place) return;
    const timer = window.setTimeout(() => {
      restoredQueryRan.current = true;
      void runDetailsQuery(page, appliedFilters, sort, pageSize, true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [appliedFilters, hasSearched, manifest, page, pageSize, place, runDetailsQuery, searchRevision, sort, tab, urlHydrated]);
  const requestSearch = () => { restoredQueryRan.current = false; setHasSearched(true); setSearchRevision((value) => value + 1); };

  // Figures describe the whole selection, not the page: they are computed once per search, after the page shows.
  const figuresKey = search?.narrow ? search.key : "";
  useEffect(() => {
    if (!search || !figuresKey) return;
    let cancelled = false;
    const { key, source, conditions, marketOnly } = search;
    (async () => {
      try {
        const database = await engineOf(search);
        const connection = await database.connect();
        try {
          const rows = await connection.query(figuresSql(source, conditions, marketOnly));
          if (!cancelled) setFigures({ key, rows: toFigures(rows.toArray().map((row) => row.toJSON() as Row)) });
          // Year by year, after the figures, which are not kept waiting. Without them, the figures stay.
          if (search.years.length > 1) try {
            const years = await connection.query(yearlyFiguresSql(source, conditions, marketOnly));
            if (!cancelled) setYearly({ key, rows: toYearly(years.toArray().map((row) => row.toJSON() as Row)) });
          } catch (error) {
            console.error(error);
            if (!cancelled) setYearly({ key, rows: [] });
          }
        } finally { await connection.close(); }
      } catch (error) {
        console.error(error);
        if (!cancelled) setFigures({ key, rows: null });
      }
    })();
    return () => { cancelled = true; };
    // `search` changes with every page; its key does not.
  }, [figuresKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The map shows every sale of the selection, not the page: one pin per parcel, read once per search, after the page shows.
  const pinsKey = search?.narrow && search.geography ? search.key : "";
  useEffect(() => {
    if (!search || !pinsKey) return;
    let cancelled = false;
    const { key, source, geography, conditions } = search;
    (async () => {
      try {
        const database = await engineOf(search);
        const connection = await database.connect();
        try {
          const rows = await connection.query(pinsSql(source, geography, conditions));
          if (!cancelled) setPins({ key, found: toPins(rows.toArray().map((row) => row.toJSON() as Row)) });
        } finally { await connection.close(); }
      } catch (error) {
        console.error(error);
        if (!cancelled) setPins({ key, found: null }); // The map keeps the pins of the page.
      }
    })();
    return () => { cancelled = true; };
  }, [pinsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- The history of a parcel and of an address ---------- */

  // The other sales of the parcel of the open sale, over every year and whatever the search. The visitor opened a sale:
  // the years the search did not read are read now, and the page says so.
  const openParcel = selectedSale ? mainParcel(selectedSale) : null;
  const parcelRead = selectedSale && openParcel && search?.every ? `${search.department}:${selectedSale.key}` : "";
  useEffect(() => {
    if (!selectedSale || !openParcel || !search?.every || !parcelRead) return;
    let cancelled = false;
    const { department: code, geography, every } = search;
    const show = (history: SaleHistory) => { if (!cancelled) setParcelSales({ key: parcelRead, history }); };
    const wasHeld = holdsFiles(code, every.files);
    show({ state: "reading", files: null });
    (async () => {
      try {
        const database = await engineWith(code, every.files, (done, total) => show({ state: "reading", files: { done, total } }));
        const connection = await database.connect();
        try {
          const keys = parcelSalesSql(every.source, openParcel, lotsOn(selectedSale, openParcel), selectedSale.key);
          show({ state: "ready", ...await readHistory(connection, every.source, geography, keys) });
        } finally { await connection.close(); }
        // Every year is now held: the sales of the searched address can be shown without reading anything.
        if (!wasHeld && !cancelled) setHeldTurn((turn) => turn + 1);
      } catch (error) {
        console.error(error);
        show({ state: "failed" });
      }
    })();
    return () => { cancelled = true; };
    // The sale and the department say it all: `search` changes with every page.
  }, [parcelRead, parcelTurn]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sales at the searched address itself, over every year and whatever the filters. Read after the list shows, and
  // once per address: neither the year nor the filters change them.
  const soldSince = salesSince(manifest, search?.department); // "janvier 2014": how far back these histories go.
  const at = search?.every ? search.at : null;
  const addressRead = search && at ? JSON.stringify([search.department, at]) : "";
  const addressTurn = addressAsked?.key === addressRead ? addressAsked.turn : 0;
  const addressKnown = useRef({ key: "", state: "" }); // What the block shows, for the effect below, which must not run again each time it changes.
  const searchKey = search?.key ?? "";
  useEffect(() => {
    const known = addressKnown.current.key === addressRead ? addressKnown.current.state : "";
    if (!search?.every || !at || !addressRead || known === "ready") return;
    let cancelled = false;
    const show = (history: SaleHistory) => {
      if (cancelled) return;
      addressKnown.current = { key: addressRead, state: history.state };
      setAddressSales({ key: addressRead, history });
    };
    const { department: code, geography, every } = search;
    if (!addressTurn && !holdsFiles(code, every.files)) {
      // The other years weigh tens of megabytes: they are not read for sales the visitor did not ask for.
      if (known !== "unread") show({ state: "unread" });
      return;
    }
    show({ state: "reading", files: null });
    (async () => {
      try {
        const database = await engineWith(code, every.files, (done, total) => show({ state: "reading", files: { done, total } }));
        const connection = await database.connect();
        try {
          // The parcels around the point of the address: where its number is looked for when DVF writes the street another way.
          const around = geography ? (await connection.query(nearParcelsSql(geography, at.latitude, at.longitude, ADDRESS_RADIUS))).toArray()
            .map((row) => String((row.toJSON() as Row).parcel_key)) : [];
          const found = await readHistory(connection, every.source, geography, addressSalesSql(every.source, atAddressCondition(at.address, at.insee, around)));
          if (cancelled) return;
          show({ state: "ready", ...found });
          setAddressAsked(null); // Asked once: another address, later, is not read without being asked.
        } finally { await connection.close(); }
      } catch (error) {
        console.error(error);
        show({ state: "failed" });
      }
    })();
    return () => { cancelled = true; };
    // Looked at again after each search and each reading: the engine may now hold every year.
  }, [addressRead, addressTurn, heldTurn, searchKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- Places ---------- */

  useEffect(() => {
    if (!searchWaiting || !placesSettled) return;
    const timer = window.setTimeout(() => { setSearchWaiting(false); void searchAddress(); }, 0);
    return () => window.clearTimeout(timer);
  });

  async function searchAddress() {
    const text = query.trim();
    if (!text) return;
    if (!placesSettled) {
      setSearchWaiting(true); // Sent before the list of communes arrived: answer as soon as it is there.
      return;
    }
    if (matches.length) {
      choosePlace(matches[0]);
      return;
    }
    const request = ++geocodeRef.current;
    setSearchMessage("");
    try {
      const url = new URL("https://data.geopf.fr/geocodage/search");
      url.searchParams.set("q", text);
      url.searchParams.set("limit", "5");
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Address service: ${response.status}`);
      const result = await response.json() as {
        features?: Array<{ properties?: Record<string, unknown>; geometry?: { coordinates?: number[] } }>;
      };
      if (request !== geocodeRef.current) return; // The visitor typed or chose something else meanwhile.
      const located = (result.features ?? []).map((feature): Place => {
        const properties = feature.properties ?? {};
        const cityCode = String(properties.citycode ?? "");
        const address = [properties.housenumber, properties.street]
          .map((part) => String(part ?? "").trim())
          .filter(Boolean)
          .join(" ");
        return {
          label: String(properties.label ?? "Adresse"),
          kind: "commune",
          insee_code: cityCode,
          department: departmentOfCommune(cityCode),
          code_postal: String(properties.postcode ?? ""),
          address: address || undefined,
          municipality: properties.type === "municipality" || undefined,
          longitude: feature.geometry?.coordinates?.[0],
          latitude: feature.geometry?.coordinates?.[1],
        };
      }).filter((item) => item.insee_code && item.department);
      const found = located.filter((item) => manifest?.departments[item.department]);
      setBanPlaces(found);
      if (found.length === 1) choosePlace(found[0]);
      else if (!found.length) setSearchMessage(located.length
        ? "Ce lieu se trouve dans un département absent des données : le Bas-Rhin, le Haut-Rhin, la Moselle et Mayotte ne figurent pas dans DVF."
        : `Aucun lieu trouvé pour « ${text} ». Vérifiez l’orthographe, ou cherchez la commune ou le code postal.`);
    } catch (error) {
      if (request !== geocodeRef.current) return;
      console.error(error);
      setSearchMessage("La recherche d’adresse ne répond pas pour le moment. Vous pouvez chercher une commune ou un code postal.");
    }
  }

  /** A commune, a section or an address: its sales open and the search runs. `open`: "kpis" shows its indicators instead. */
  function choosePlace(next: Place, open: "details" | "kpis" = "details") {
    cancelRequest();
    cancelPin();
    if (open === "details") warmEngine();
    geocodeRef.current += 1;
    const url = new URL(window.location.href);
    url.searchParams.delete("sale");
    window.history.replaceState(null, "", url);
    setPlace(next);
    setPlaceRestoreMessage("");
    setPlaceRestorePending(false);
    setQuery(placeName(next.label));
    setSearchMessage("");
    setTab(open);
    setSales([]);
    setSearch(null);
    setSelectedSale(null);
    setSaleRestoreMessage("");
    setBanPlaces([]);
    setPage(0);
    setDepartment(next.department);
    setResultCount(null);
    setDuckError("");
    setFilterProblem("");
    const scoped = (current: Filters) => ({ ...current, address: next.address ?? "", radius: isLocated(next) ? DEFAULT_RADIUS : "" });
    setFilters(scoped);
    setAppliedFilters(scoped);
    if (open === "details") requestSearch(); // Runs once the place has reached the state.
    else { setHasSearched(false); restoredQueryRan.current = false; }
  }

  function clearPlace() {
    cancelRequest();
    cancelPin();
    geocodeRef.current += 1;
    const selectedAddress = place?.address;
    // The place stays in the history entry being left, so that "back" finds it again. The address of the
    // page is written again, without the place, before the place is looked up in it (see the effects above).
    const url = new URL(window.location.href);
    url.searchParams.delete("sale");
    window.history.replaceState(null, "", url);
    setPlace(null);
    setPlaceRestoreMessage("");
    setPlaceRestorePending(false);
    setQuery("");
    setSearchMessage("");
    setBanPlaces([]);
    setDepartment("all");
    setSales([]);
    setSearch(null);
    setHasSearched(false);
    setSelectedSale(null);
    setSaleRestoreMessage("");
    restoredQueryRan.current = false;
    setPage(0);
    setResultCount(null);
    setDuckError("");
    const unscoped = (current: Filters) => ({ ...current, radius: "", address: selectedAddress && current.address === selectedAddress ? "" : current.address });
    setFilters(unscoped);
    setAppliedFilters(unscoped);
  }

  /** The first screen: no place, no filter, no chosen year. */
  function goHome() {
    clearPlace();
    setFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setFilterProblem("");
    setChosen(null);
    setTab("home");
  }

  function browseDepartment(code: string) {
    if (!code) return;
    warmEngine();
    clearPlace();
    setDepartment(code);
    setFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setTab("details");
    requestSearch();
  }

  // One department or less: light enough to search without being asked.
  const narrowScope = Boolean(place) || department !== "all";

  function openTab(next: "details" | "kpis") {
    setTab(next);
    if (next === "details" && !hasSearched && narrowScope && !placeRestoreMessage) requestSearch();
  }

  function chooseYear(next: string) {
    cancelRequest();
    cancelPin();
    forgetSaleLink();
    setSelectedSale(null);
    setChosen(next);
    setPage(0);
    setDuckError("");
    if (hasSearched && narrowScope) { requestSearch(); return; } // The same search, for the other year.
    setSales([]);
    setSearch(null);
    setHasSearched(false);
    setResultCount(null);
  }

  /** The commune of a row of figures. Built from the row when the list of places does not hold it: not read yet, or a commune published without its name. */
  const communeOf = (row: Kpi): Place => places.find((item) => item.kind === "commune" && item.insee_code === row.insee_code)
    ?? { label: row.commune, kind: "commune", insee_code: row.insee_code, department: row.department, code_postal: row.code_postal };

  /* ---------- Filters ---------- */

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => {
      const next = { ...current, [key]: value };
      // A distance is measured from the address chosen in the search bar: another text typed meanwhile is given up,
      // so that the field never names an address the search does not use.
      if (key === "radius" && value && place) next.address = place.address ?? "";
      return next;
    });
  }

  function applyFilters(next = filters) {
    const problem = validateFilters(next);
    setFilterProblem(problem);
    if (problem) return;
    setFiltersOpen(false);
    setFilters(next);
    setAppliedFilters(next);
    setPage(0);
    setTab("details");
    setPlaceRestoreMessage(""); // The visitor searches what is shown: the place of the link is given up.
    if (place?.address && !next.radius && next.address !== place.address) {
      // The text is no longer the address chosen in the search bar: the place is its commune, searched for that text.
      // A commune the list does not hold, or not yet, is named from the address: the address service writes it after the postal code.
      const commune = places.find((item) => item.kind === "commune" && item.insee_code === place.insee_code)
        ?? { ...place, label: /^.*\b\d{5}\s+(\S.*)$/.exec(place.label)?.[1].trim() || `Commune ${place.insee_code}`, address: undefined, latitude: undefined, longitude: undefined };
      setPlace(commune);
      setQuery(placeName(commune.label));
    }
    void runDetailsQuery(0, next);
  }

  // What the place itself asks for stays when the filters are emptied.
  const placeFilters = (): Filters => ({ ...EMPTY_FILTERS, address: place?.address ?? "", radius: isLocated(place) ? DEFAULT_RADIUS : "" });

  /** Without its address, the place is its commune: `applyFilters` sees to it. */
  function removeFilters(keys: Array<keyof Filters>) {
    applyFilters({ ...appliedFilters, ...Object.fromEntries(keys.map((key) => [key, ""])) });
  }

  /* ---------- Download ---------- */

  async function exportCsv() {
    if (!sales.length) return;
    if (!search) return;
    if ((resultCount ?? 0) > EXPORT_LIMIT) {
      setDuckError(`Le téléchargement est limité à ${count(EXPORT_LIMIT)} ventes. Choisissez un département ou ajoutez des filtres.`);
      return;
    }
    const fileName = search.file;
    const request = ++requestRef.current;
    setQuerying(true);
    setDuckError("");
    try {
      const database = await engineOf(search);
      const connection = await database.connect();
      try {
        const { source, geography, conditions } = search;
        const everySale = pageSql(source, conditions, { column: "date_mutation", direction: "DESC" });
        // One line per published row; sale_key tells which lines share the same price.
        const columns = ["sale_key", ...SALE_FIELD_LABELS.map(([key]) => key), "latitude", "longitude"];
        const chunks = ["\uFEFF", columns.map(csvCell).join(",") + "\r\n"];
        // Read in batches: only the text is kept in memory.
        for await (const batch of await connection.send(rowsSql(source, geography, conditions, everySale, false))) {
          chunks.push(batch.toArray().map(toRow).map((row) => columns.map((column) => csvCell(row[column])).join(",") + "\r\n").join(""));
        }
        if (request !== requestRef.current) return;
        const url = URL.createObjectURL(new Blob(chunks, { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
      } finally { await connection.close(); }
    } catch (error) {
      if (request === requestRef.current) {
        console.error(error);
        setDuckError("Le fichier n’a pas pu être préparé. Réessayez, ou réduisez la sélection.");
      }
    } finally { if (request === requestRef.current) setQuerying(false); }
  }

  /* ---------- One sale ---------- */

  // "list" is the table: the name comes from the page address and must not change.
  const view = !wide ? (resultsView === "map" ? "map" : "rows") : resultsView === "list" ? "table" : resultsView;
  const panelOpen = Boolean(selectedSale) || Boolean(pinRead); // A sale, or the wait for the sale of a pin.
  const covering = view === "split" && panelOpen; // The sale takes the place of the list; the map stays.
  const beside = wide && view === "map" && panelOpen; // The sale opens in a column beside the map.

  const forgetSaleLink = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("sale");
    window.history.replaceState(null, "", url);
    setSaleRestoreMessage("");
  };
  const selectSale = useCallback((sale: Sale) => { cancelPin(); setSelectedSale(sale); setSaleRestoreMessage(""); }, [cancelPin]);
  const openSale = (sale: Sale) => {
    if (!panelOpen) listScroll.current = window.scrollY;
    selectSale(sale);
  };
  /** A pin opens the most recent sale of its parcel. One that is not on the page is read at that moment. */
  const openPin = (pin: Pin) => {
    if (!search) return;
    const known = sales.find((sale) => sale.key === pin.sale.sale_key) ?? opened.current.sales.get(pin.sale.sale_key);
    if (known) { openSale(known); return; }
    if (!panelOpen) listScroll.current = window.scrollY;
    const request = ++pinRef.current; // A pin opened meanwhile wins.
    const { key, source, geography, conditions } = search;
    setPinRead({ pin, failed: false });
    void (async () => {
      try {
        const database = await engineOf(search);
        const connection = await database.connect();
        try {
          const rows = await connection.query(pageRowsSql(source, geography, conditions, [pin.sale]));
          const [sale] = groupSales(rows.toArray().map(toRow), [pin.sale.sale_key]);
          if (request !== pinRef.current) return;
          if (!sale) throw new Error(`The sale of the pin ${pin.parcel} was not found`);
          if (opened.current.key === key) opened.current.sales.set(sale.key, sale);
          selectSale(sale);
        } finally { await connection.close(); }
      } catch (error) {
        if (request !== pinRef.current) return;
        console.error(error);
        setPinRead({ pin, failed: true });
      }
    })();
  };
  // Previous and next: one history entry for the visit of the page, not one per sale.
  const moveTo = (sale: Sale) => { popNavigationRef.current = true; selectSale(sale); };
  /**
   * A sale of the history of a parcel or of an address opens in the panel. It may be of another year, or outside the
   * filters: it is kept apart from the list, like the sale of a pin, so that back and forward find it.
   */
  const openRelated = (sale: Sale) => {
    if (sale.key === selectedSale?.key && !pinRead) return; // Already open: nothing changes, not even the history of the browser.
    const listed = sales.find((item) => item.key === sale.key);
    if (!listed && search && opened.current.key === search.key) opened.current.sales.set(sale.key, sale);
    if (panelOpen) popNavigationRef.current = true; // From one sale to the next in the panel: one history entry for the visit.
    else listScroll.current = window.scrollY;
    selectSale(listed ?? sale);
    // The row chosen leaves with the sale it was in: the focus goes to the title of the sale now shown.
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-sale-detail] [data-sale-title]")?.focus());
  };
  const closeSale = () => {
    // The wait for the sale of a pin closes like a sale; the sale that was open under it closes with it.
    const sale = pinRead ? null : selectedSale;
    const parcel = pinRead ? pinRead.pin.parcel : sale?.parcelKey;
    if (!panelOpen) return;
    cancelPin();
    forgetSaleLink();
    setSelectedSale(null);
    const top = view === "split" ? listScroll.current : null;
    listScroll.current = null;
    // The list is back in the page: put it where it was, and the keyboard focus on the sale that was open
    // (its row, or the pin of its parcel when the sale is not in the list, or when only the map is shown).
    window.requestAnimationFrame(() => {
      if (top !== null) window.scrollTo({ top });
      // Its row in the list, or among the sales of the searched address.
      const row = sale ? [...document.querySelectorAll<HTMLElement>(`[data-toggle="${CSS.escape(sale.key)}"], button[data-related="${CSS.escape(sale.key)}"]`)].find((element) => element.offsetParent) : undefined;
      const pin = parcel ? document.querySelector(`.pin[data-parcel="${CSS.escape(parcel)}"]`)?.closest<HTMLElement>(".leaflet-marker-icon") : null;
      // Neither a row nor a pin (the map alone, for sales without a position; a pin back in its group): the title of the results.
      (row ?? pin ?? document.querySelector<HTMLElement>("[data-results-title]"))?.focus({ preventScroll: top !== null });
    });
  };
  const toggleSale = (sale: Sale) => { if (sale.key === selectedSale?.key) closeSale(); else openSale(sale); };
  const selectedSaleIndex = selectedSale ? sales.indexOf(selectedSale) : -1;

  const selectedKey = selectedSale?.key ?? null;
  useEffect(() => {
    const wasOpen = panelWasOpen.current;
    panelWasOpen.current = panelOpen;
    if (!covering || wasOpen) return;
    // The list was scrolled: bring the sale, or the wait for it, to the top, under the bar that stays there.
    const panel = document.querySelector<HTMLElement>("[data-sale-detail], [data-sale-waiting]");
    const bar = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
    if (panel && panel.getBoundingClientRect().top < bar) panel.scrollIntoView({ block: "start" });
  }, [covering, panelOpen]);
  useEffect(() => {
    const wasOpen = saleWasOpen.current;
    saleWasOpen.current = Boolean(selectedKey);
    if (!selectedKey || !(covering || beside) || wasOpen) return;
    // The sale of a pin gets the focus when it is shown, not while it is read: there is no title to go to before.
    document.querySelector<HTMLElement>("[data-sale-detail] [data-sale-title]")?.focus({ preventScroll: true });
  }, [beside, covering, selectedKey]);

  const distanceOf = useCallback((sale: Sale) => isLocated(place) && sale.latitude !== null && sale.longitude !== null
    ? metresBetween([place.latitude, place.longitude], [sale.latitude, sale.longitude]) : null, [place]);
  const copySaleLink = async () => {
    if (!selectedSale) return;
    const url = new URL(window.location.href);
    url.searchParams.set("sale", selectedSale.key);
    await navigator.clipboard.writeText(url.toString());
  };
  // A sale opened from its pin and absent from the page has no neighbour in the list: neither previous nor next.
  const saleDetail = (placement: "row" | "column" | "sheet") => pinRead
    ? <SaleWaiting failed={pinRead.failed} onRetry={() => openPin(pinRead.pin)} onClose={placement === "sheet" ? undefined : closeSale} back={placement === "column" && view === "split"} />
    : selectedSale && <SaleDetail sale={selectedSale} far={distanceOf(selectedSale)}
      history={openParcel ? <ParcelSales sale={selectedSale} since={soldSince} onOpen={openRelated} onRetry={() => setParcelTurn((turn) => turn + 1)}
        history={completing ? { state: "reading", files: reading } : !search?.every ? null : parcelSales?.key === parcelRead ? parcelSales.history : { state: "reading", files: null }} /> : undefined}
      onClose={placement === "sheet" ? undefined : closeSale} back={placement === "column" && view === "split"} onCopy={copySaleLink}
      onPrevious={selectedSaleIndex > 0 ? () => moveTo(sales[selectedSaleIndex - 1]) : undefined}
      onNext={selectedSaleIndex >= 0 && selectedSaleIndex < sales.length - 1 ? () => moveTo(sales[selectedSaleIndex + 1]) : undefined}
      onMethod={() => setMethodOpen(true)} />;

  /* ---------- What is shown ---------- */

  const shownColumns = columns ?? defaultColumns(appliedFilters);
  const chooseColumns = (next: string[] | null) => { popNavigationRef.current = true; setColumns(next); storeColumns(next); };
  const mapCentre = useMemo((): [number, number] | undefined => hasPoint(place) ? [place.latitude, place.longitude] : undefined, [place]);
  const nearRadius = search?.near?.radius;
  const mapNear = useMemo(() => mapCentre && nearRadius ? { centre: mapCentre, radius: nearRadius } : undefined, [mapCentre, nearRadius]);
  const firstLoad = querying && !sales.length;
  // The pins of the page are drawn first, and alone for the whole country; then those of every sale of the selection,
  // with the pins of the page that are not among them (beyond the limit of the map).
  const pagePinList = useMemo(() => pagePins(sales), [sales]);
  const located = useMemo(() => pagePinList.reduce((sum, pin) => sum + pin.sales, 0), [pagePinList]);
  const selectionPins = search && pins?.key === search.key ? pins.found : null;
  const pinsPending = Boolean(pinsKey) && pins?.key !== pinsKey;
  const mapPins = useMemo(() => {
    if (!selectionPins) return pagePinList;
    const drawn = new Set(selectionPins.pins.map((pin) => pin.parcel));
    const others = pagePinList.filter((pin) => !drawn.has(pin.parcel));
    return others.length ? [...selectionPins.pins, ...others] : selectionPins.pins;
  }, [pagePinList, selectionPins]);
  const mapSales = useMemo((): MapSales => selectionPins
    ? { all: true, placed: selectionPins.located, total: resultCount ?? 0, parcels: selectionPins.parcels, early: Boolean(search?.early) }
    : { all: false, placed: located, total: sales.length, pending: pinsPending },
  [located, pinsPending, resultCount, sales.length, search?.early, selectionPins]);
  // The search whose sales were placed on the map at least once: an older page of it keeps the map, and the view chosen on it.
  const [mappedSearch, setMappedSearch] = useState<string | null>(null);
  if (search && mapPins.length > 0 && mappedSearch !== search.key) setMappedSearch(search.key);
  const nothingToDraw = !mapPins.length && !mapCentre && mappedSearch !== search?.key;
  // Nothing to draw: no sale has a position and no address was searched. A map of the whole country would say nothing about these sales.
  const noMap = sales.length > 0 && nothingToDraw && !pinsPending;
  // Not known yet: the frame of the map waits, rather than a map shown first and withdrawn after.
  const mapWaiting = nothingToDraw && (firstLoad || pinsPending);
  const geographyCoverage = useMemo(() => {
    const entries = year === "all"
      ? Object.values(manifest?.geography ?? {})
      : manifest?.geography?.[year] ? [manifest.geography[year]] : [];
    const total = entries.reduce((sum, entry) => sum + entry.coverage.total_rows, 0);
    const matched = entries.reduce((sum, entry) => sum + entry.coverage.rows_with_coordinates, 0);
    return total ? { total, matched, rate: matched / total, period: year === "all" ? "les années qui ont des positions" : year } : null;
  }, [manifest, year]);

  const ready = loadState === "ready";
  const since = positionsSince(manifest);
  const published = manifest?.generated_at ? new Date(manifest.generated_at).toLocaleDateString("fr-FR") : "";
  const coveredYears = availableYears.length ? `${availableYears.at(-1)} à ${yearLabel(manifest, availableYears[0])}` : "";
  const departments = useMemo(() => sortedDepartments(Object.keys(manifest?.departments ?? {})), [manifest]);
  const placeTitle = place ? placeName(place.label) : department !== "all" ? departmentName(department) : "Toute la France";
  const placeDetail = place ? [
    place.kind === "section" ? "Section cadastrale" : !place.address && place.code_postal ? `Code postal ${postcode(place.code_postal)}` : "",
    departmentName(place.department),
  ].filter(Boolean).join(", ") : "";
  const pending = JSON.stringify(filters) !== JSON.stringify(appliedFilters);
  const tagCount = filterCount(appliedFilters);

  // The search field of the first screen disappears with it: without this, the keyboard focus would be lost.
  const title = useRef<HTMLHeadingElement>(null);
  const tabBefore = useRef(tab);
  useEffect(() => {
    const before = tabBefore.current;
    tabBefore.current = tab;
    // On a wide first screen, the search field takes the focus itself.
    if ((before === "home") !== (tab === "home") && !(tab === "home" && wide)) title.current?.focus({ preventScroll: true });
  }, [tab, wide]);

  useEffect(() => {
    document.title = tab === "home" ? "DVF Explorer, les ventes immobilières en France"
      : `${placeTitle}, ${tab === "kpis" ? "indicateurs" : "ventes"}${year && year !== "all" ? ` ${year}` : ""} | DVF Explorer`;
  }, [placeTitle, tab, year]);

  useEffect(() => {
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => { if (!storedTheme()) setTheme(deviceTheme()); };
    device.addEventListener("change", follow);
    return () => device.removeEventListener("change", follow);
  }, []);
  const switchTheme = () => { const next = theme === "dark" ? "light" : "dark"; chooseTheme(next); setTheme(next); };

  const suggestions = useMemo((): Suggestion[] => {
    // The answers of one request to the address service: their rank does not change while they are shown.
    if (banPlaces.length > 1) return banPlaces.map((item, index) => ({ key: `address:${index}`, label: item.label, detail: item.municipality ? "commune" : "adresse" }));
    if (place && query === placeName(place.label)) return [];
    // Sections of two communes of the same name read the same: the postal code tells them apart.
    return matches.map((item) => ({ key: placeKey(item), label: placeName(item.label),
      detail: item.kind === "section" ? ["section cadastrale", postcode(item.code_postal) || departmentName(item.department)].join(", ") : postcode(item.code_postal) || item.insee_code }));
  }, [banPlaces, matches, place, query]);
  const chooseSuggestion = (key: string) => {
    const next = key.startsWith("address:") ? banPlaces[Number(key.slice("address:".length))] : matches.find((item) => placeKey(item) === key);
    if (next) choosePlace(next);
  };
  const typeQuery = (value: string) => {
    if (value.trim()) warmEngine(); // A place is being typed: its sales will be searched. Not before, the engine weighs several megabytes.
    setQuery(value); setBanPlaces([]); setSearchWaiting(false); setSearchMessage(""); geocodeRef.current += 1;
  };
  const tryExample = (example: string) => { typeQuery(example); setSearchWaiting(true); };
  const searchBox = (large: boolean) => <SearchBox value={query} onChange={typeQuery} onSubmit={() => void searchAddress()} suggestions={suggestions} onChoose={chooseSuggestion}
    waiting={searchWaiting} onClear={!large && place ? goHome : undefined} large={large} autoFocus={large && wide} />;

  const home = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return; // A new tab or window: the link does it.
    event.preventDefault();
    goHome();
  };
  const tabKeys = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const next = tab === "details" ? "kpis" : "details";
    openTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  const loadNotice = !ready && (loadState === "loading"
    ? <p role="status" className="mt-4 text-ink-2">Lecture des données publiées…</p>
    : <ErrorNote className="mt-4"><p>{loadMessage || NOT_PUBLISHED}</p><button type="button" className="link mt-1" onClick={() => window.location.reload()}>Recharger la page</button></ErrorNote>);

  const shownYear = search?.year ?? year; // While another year is being read, the list is still the one of the year before.
  const heading = resultCount === null ? (duckError ? "Les ventes ne sont pas affichées"
    : reading ? `Lecture des ventes : ${plural(reading.done, "fichier")} sur ${count(reading.total)}…` : "Recherche des ventes…")
    : `${plural(resultCount, "vente")}${search?.near ? ` à moins de ${distance(search.near.radius)}` : search?.street ? " dans la rue" : ""}${shownYear !== "all" ? ` en ${shownYear}` : ""}`;
  // A link whose place could not be found, or data that could not be read: nothing is being searched.
  const stopped = Boolean(placeRestoreMessage) || loadState === "error" || loadState === "empty";
  const dimmed = querying && !completing; // The first page is not about to change: it is not dimmed while the rest is read.
  const saleRows = <div aria-busy={querying} className={dimmed ? "opacity-60" : undefined}>
    <SaleList sales={sales} columns={shownColumns} selected={selectedKey} onToggle={toggleSale} distanceOf={distanceOf} />
  </div>;
  const pager = resultCount !== null && resultCount > 0 && <Pager page={page} pageSize={pageSize} total={resultCount} querying={querying}
    onPage={(next) => void runDetailsQuery(next, appliedFilters)}
    onPageSize={(size) => { setPageSize(size); setPage(0); void runDetailsQuery(0, appliedFilters, sort, size); }} />;
  const map = (className: string) => (
    <Boundary fallback={(retry) => (
      <div className={`map-frame grid place-items-center p-6 text-center ${className}`}>
        <div><p className="text-ink-2">La carte n’a pas pu s’afficher. Les ventes restent dans la liste.</p><button type="button" className="link mt-2" onClick={retry}>Réessayer</button></div>
      </div>
    )}>
      <SaleMap className={className} pins={mapPins} sales={mapSales} selected={pinRead ? pinRead.pin.parcel : selectedSale?.parcelKey ?? null} onSelect={openPin}
        viewKey={search?.key ?? ""} centre={mapCentre} near={mapNear} wheel={wide} since={since} />
    </Boundary>
  );
  const mapPlaceholder = (className: string) => (
    <div className={`map-frame grid place-items-center p-6 text-center ${className}`}><p role="status" className="text-ink-2" data-map-pending>{completing ? "La carte s’affichera quand toutes les années seront lues." : "Recherche des positions…"}</p></div>
  );
  const noMapNotice = (
    <div data-map-count="0">
      <Empty title="Pas de carte pour ces ventes" actions={view === "map" ? <button type="button" className="btn" onClick={() => {
        setResultsView("split");
        // The button leaves with this message: the focus goes to the title of the results, above the list.
        window.requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-results-title]")?.focus({ preventScroll: true }));
      }}>Afficher la liste</button> : undefined}>
        {selectionPins
          ? <p>Aucune vente de cette sélection n’a de position publiée.{since ? ` Avant ${since}, une vente est placée quand sa parcelle a été vendue depuis.` : ""}</p>
          : <p>Aucune vente de cette page n’a de position publiée.{since ? ` Les positions ne sont disponibles que depuis ${since}.` : ""}</p>}
      </Empty>
    </div>
  );
  const mapOrNot = (className: string) => completing ? mapPlaceholder(className) : noMap ? noMapNotice : mapWaiting ? mapPlaceholder(className) : map(className);
  // With the first page, the sales of the address are on their way too: every year is being read.
  const addressComing = completing && isLocated(place) && Number(appliedFilters.radius) > 0 && readAddress(place.address ?? "");
  const addressHistory: SaleHistory | null = addressComing ? { state: "reading", files: null } : addressRead && addressSales?.key === addressRead ? addressSales.history : null;
  const addressBlock = (className = "") => addressHistory && <AddressSales className={className} history={addressHistory} since={soldSince} selected={selectedKey} onOpen={openRelated}
    onShow={() => setAddressAsked({ key: addressRead, turn: 1 })} onRetry={() => setAddressAsked({ key: addressRead, turn: addressTurn + 1 })} />;
  const nothing = duckError ? null : !search ? null : (
    <Empty title="Aucune vente ne correspond" actions={<>
      {tagCount > 0 && <button type="button" className="btn" onClick={() => applyFilters(placeFilters())}>Retirer les filtres</button>}
      {year !== "all" && <button type="button" className="btn" onClick={() => chooseYear("all")}>Chercher sur toutes les années</button>}
    </>}>
      <p>{search.near ? "Aucune parcelle vendue à cette distance pour cette période. Essayez une distance plus grande ou une autre année."
        : tagCount > 0 ? "Retirez un filtre ou choisissez une autre année." : "Aucune vente n’est publiée ici pour cette période."}</p>
    </Empty>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="no-print border-b border-line bg-bg lg:sticky lg:top-0 lg:z-40">
        <div className="mx-auto flex max-w-[96rem] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 lg:h-14 lg:flex-nowrap lg:px-8 lg:py-0">
          {BEHIND_PORTAL && (
            <a href="/" aria-label="Retour au portail" className="-my-1 inline-flex min-h-11 min-w-11 items-center justify-center gap-2 text-ink-2 hover:text-ink hover:underline max-sm:-ml-3 max-sm:-mr-4">
              <Icon name="chevron-left" size={20} className="sm:hidden" />
              <span className="max-sm:hidden">Portail</span>
              <Icon name="chevron-right" size={14} className="max-sm:hidden" />
            </a>
          )}
          <a href={BASE} onClick={home} className="text-md font-semibold tracking-tight">DVF Explorer</a>
          {tab !== "home" && <div className="order-last flex w-full lg:order-none lg:w-auto lg:max-w-2xl lg:flex-1">{searchBox(false)}</div>}
          <div className="ml-auto flex items-center gap-1 max-sm:-mr-3">
            <button type="button" className="btn btn-quiet" onClick={() => setMethodOpen(true)}>Méthode et limites</button>
            <button type="button" className="btn btn-quiet btn-icon" onClick={switchTheme} aria-label={theme === "dark" ? "Passer au thème clair" : "Passer au thème sombre"}>
              <Icon name={theme === "dark" ? "sun" : "moon"} />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {tab === "home" ? (
          <div className="mx-auto max-w-3xl px-4 pb-20 pt-10 lg:pt-20">
            <h1 ref={title} tabIndex={-1} className="text-xl">Les ventes immobilières, adresse par adresse</h1>
            <p className="mt-3 text-md text-ink-2">
              Le prix, la date et la surface de chaque vente enregistrée en France{coveredYears ? `, de ${coveredYears}` : ""}, d’après les données publiées par l’administration fiscale.
            </p>
            <div className="mt-7 flex">{searchBox(true)}</div>
            {searchMessage && <p role="status" className="mt-3">{searchMessage}</p>}
            <p className="mt-4 text-ink-2">Par exemple : {EXAMPLES.map((example, index) => <span key={example}>{index > 0 && ", "}<button type="button" className="link" onClick={() => tryExample(example)}>{example}</button></span>)}</p>
            {loadNotice}
            <div className="mt-10 flex flex-wrap items-end gap-x-6 gap-y-4 border-t border-line pt-6">
              <label className="block">
                <span className="label">Toutes les ventes d’un département</span>
                <Select className="w-72" value="" disabled={!ready} onChange={(event) => browseDepartment(event.target.value)}>
                  <option value="" disabled>Choisir un département</option>
                  {departments.map((code) => <option key={code} value={code}>{departmentOption(code)}</option>)}
                </Select>
              </label>
              <button type="button" className="btn" disabled={!ready} onClick={() => openTab("kpis")}>Prix médians par commune</button>
            </div>
            <dl className="mt-10 grid gap-x-8 gap-y-6 border-t border-line pt-6 sm:grid-cols-3">
              <div>
                <dt className="font-semibold">Source officielle</dt>
                <dd className="mt-1 text-ink-2">« Demandes de valeurs foncières », publiées par la direction générale des Finances publiques sous Licence Ouverte 2.0.</dd>
              </div>
              <div>
                <dt className="font-semibold">Mise à jour</dt>
                <dd className="mt-1 text-ink-2">{published ? `Données du ${published}. ` : ""}Une vente met plusieurs mois à être publiée : les derniers mois sont incomplets.</dd>
              </div>
              <div>
                <dt className="font-semibold">Ce que ces données ne disent pas</dt>
                <dd className="mt-1 text-ink-2">Ni l’étage, ni l’état du bien, ni son année de construction, ni son diagnostic énergétique. <button type="button" className="link" onClick={() => setMethodOpen(true)}>Méthode et limites</button></dd>
              </div>
            </dl>
          </div>
        ) : (
          <div className="mx-auto max-w-[96rem] px-4 lg:px-8">
            <div className="pt-5">
              <h1 ref={title} tabIndex={-1} className="text-xl">{placeTitle}</h1>
              {placeDetail && <p className="mt-1 text-ink-2">{placeDetail}</p>}
            </div>
            {searchMessage && <p role="status" className="mt-3">{searchMessage}</p>}
            {placeRestoreMessage && <ErrorNote className="mt-3"><p>{placeRestoreMessage}</p>
              <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {placeRestoreMessage === PLACE_NOT_READ && <button type="button" className="link" onClick={() => window.location.reload()}>Recharger la page</button>}
                <button type="button" className="link" onClick={clearPlace}>Oublier ce lieu</button>
              </p>
            </ErrorNote>}
            {yearFilesError && placeRestoreMessage !== PLACE_NOT_READ && <ErrorNote className="mt-3">{yearFilesError}</ErrorNote>}
            {loadNotice}

            <div className="no-print mt-3 flex flex-wrap items-end justify-between gap-x-6 border-b border-line">
              <div className="tabs border-b-0" role="tablist" aria-label="Contenu de la page" onKeyDown={tabKeys}>
                {(["details", "kpis"] as const).map((value) => (
                  <button key={value} type="button" role="tab" id={`tab-${value}`} aria-selected={tab === value} aria-controls="tab-panel" tabIndex={tab === value ? 0 : -1}
                    onClick={() => openTab(value)}>{value === "details" ? "Ventes" : "Indicateurs"}</button>
                ))}
              </div>
              <label className="mb-1.5 flex items-center gap-2 text-ink-2">Année
                <Select className="w-52" value={year} onChange={(event) => chooseYear(event.target.value)}>
                  {!year && <option value="" disabled>Lecture…</option>}
                  <option value="all">Toutes les années</option>
                  {availableYears.map((item) => <option key={item} value={item}>{yearLabel(manifest, item)}</option>)}
                </Select>
              </label>
            </div>

            <div role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}>
              {tab === "kpis" ? (
                <Indicators year={year} period={(item) => publishedPeriod(manifest, item)} national={national} loading={ready && !yearLoaded}
                  place={place} placeTitle={placeTitle} history={placeHistory} historyPending={!figuresFailed && !trend} historyFailed={figuresFailed && !trend}
                  rows={communeRows}
                  onOpenPlace={(row) => choosePlace(communeOf(row), "kpis")}
                  onSales={(row, forYear) => {
                    const found = row ? communeOf(row) : place;
                    if (!found) return;
                    choosePlace(found);
                    if (forYear !== null) setChosen(String(forYear));
                  }}
                  onAllCommunes={clearPlace} onMethod={() => setMethodOpen(true)} />
              ) : (
                <div className="pb-6 pt-4">
                  <div className="no-print">
                    <FilterBar filters={filters} onChange={setFilter} onApply={() => applyFilters()} onReset={() => setFilters(placeFilters())} pending={pending} querying={querying}
                      searched={hasSearched} aroundAddress={isLocated(place)} departments={departments} department={place?.department ?? department}
                      onDepartment={() => undefined} problem={filterProblem} activeCount={tagCount} onMore={() => setFiltersOpen(true)} wide={wide}>
                      <ViewSwitch view={resultsView} onChange={setResultsView} wide={false} />
                    </FilterBar>
                    {filterProblem && !filtersOpen && <ErrorNote className="mt-3">{filterProblem}</ErrorNote>}
                    {tagCount > 0 && <div className="mt-3"><FilterTags applied={appliedFilters} onRemove={removeFilters} onClear={() => applyFilters(placeFilters())} /></div>}
                  </div>

                  {stopped ? (
                    placeRestoreMessage ? <Empty title="Les ventes ne sont pas affichées"><p>Choisissez un lieu dans la barre de recherche, ou oubliez le lieu de ce lien pour continuer sans lui.</p></Empty> : null
                  ) : !hasSearched ? (
                    <Empty title={narrowScope ? "Les ventes ne sont pas encore affichées" : "Chercher dans toute la France"}>
                      {narrowScope
                        ? <p>Réglez les filtres si besoin, puis choisissez « Afficher les ventes ».</p>
                        : <p>Cette recherche lit les données de chaque département et peut prendre plusieurs minutes. Choisir une commune, une adresse ou un département dans la barre de recherche est bien plus rapide. Pour la lancer quand même, choisissez « Afficher les ventes ».</p>}
                    </Empty>
                  ) : (
                    <>
                      <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                        <div>
                          <h2 className="text-lg" aria-live="polite" tabIndex={-1} data-results-title {...(resultCount !== null && !firstLoad ? { "data-result-count": resultCount } : {})}>{heading}</h2>
                          {completing && view !== "map" && <p className="mt-0.5 text-sm text-ink-2" role="status" data-first-page>Les {count(sales.length)} ventes les plus récentes sont déjà là. Le total, les prix médians et la carte suivent.</p>}
                          {resultCount !== null && resultCount > 0 && <p className="num mt-0.5 text-sm text-ink-2">Ventes {count(page * pageSize + 1)} à {count(Math.min((page + 1) * pageSize, resultCount))}</p>}
                        </div>
                        <div className="no-print flex w-full items-center gap-2 lg:w-auto lg:flex-wrap">
                          {wide && <ViewSwitch view={resultsView} onChange={setResultsView} wide />}
                          {view !== "table" && <SortSelect className="min-w-0 flex-1 lg:flex-none" sort={sort} disabled={querying} onSort={(next) => { setSort(next); setPage(0); void runDetailsQuery(0, appliedFilters, next); }} />}
                          {view !== "map" && <ColumnPicker columns={shownColumns} custom={columns !== null} onChange={chooseColumns} compact={!wide} />}
                          <button type="button" className={`btn ${wide ? "" : "btn-icon"}`} onClick={() => void exportCsv()} disabled={!sales.length || querying}>
                            <Icon name="download" /><span className={wide ? undefined : "sr-only"}>Télécharger</span><span className="sr-only"> toutes les ventes de la sélection, au format CSV</span>
                          </button>
                        </div>
                      </div>

                      {duckError && <ErrorNote className="mt-3"><p>{duckError}</p>{duckError === SEARCH_FAILED && <button type="button" className="link mt-1" onClick={requestSearch}>Réessayer</button>}</ErrorNote>}
                      {saleRestoreMessage && <ErrorNote className="mt-3"><p>{saleRestoreMessage}</p><button type="button" className="link mt-1" onClick={forgetSaleLink}>Oublier ce lien</button></ErrorNote>}
                      {search?.street && <Note className="mt-3">Les positions des parcelles ne sont pas disponibles pour ce département : les ventes affichées sont celles de la rue, quelle que soit la distance.</Note>}
                      {search?.near && search.early && since && <Note className="mt-3">Recherche par distance : avant {since}, une vente n’est trouvée que si sa parcelle a été vendue depuis.{search.at ? " Les ventes de l’adresse elle-même sont toujours affichées." : ""}</Note>}
                      {search?.near && <Note className="mt-3">Recherche limitée au département de l’adresse, {departmentName(search.department)} : près de sa limite, des ventes du département voisin peuvent manquer.</Note>}

                      {/* Not the height of the table by year: the first sales would leave the screen, and they are what is shown. */}
                      {completing && <div className="mt-4"><SelectionFigures figures={null} pending marketOnly onMethod={() => setMethodOpen(true)} yearly={null} years={[]} period={String} wide={wide} /></div>}
                      {search && sales.length > 0 && <div className="mt-4">
                        {search.narrow
                          ? <SelectionFigures figures={figures?.key === search.key ? figures.rows : null} pending={figures?.key !== search.key} marketOnly={search.marketOnly} onMethod={() => setMethodOpen(true)}
                            yearly={yearly?.key === search.key ? yearly.rows : null} years={search.years} period={(item: number) => publishedPeriod(manifest, item)} wide={wide} />
                          : <Note>Les prix médians de la sélection sont calculés pour un département, une commune ou une adresse, pas pour toute la France.</Note>}
                      </div>}

                      <div className="mt-4">
                        {firstLoad && view !== "map" ? <ListSkeleton />
                          // No sale around the address for this search: its own sales, of every year, are still listed. One of them opens in place of the message.
                          : !sales.length && !querying ? <>{addressBlock("max-w-3xl")}{wide && panelOpen ? <div className="border-y border-line py-4">{saleDetail("column")}</div> : nothing}</>
                          : view === "split" ? (
                            <div className="grid gap-5 lg:grid-cols-[minmax(24rem,5fr)_7fr]">
                              <div className="min-w-0">
                                {covering ? <div className="border-t border-line pt-4">{saleDetail("column")}</div> : <>{addressBlock()}{saleRows}{pager}</>}
                              </div>
                              <div className="min-w-0">{mapOrNot("sticky top-[calc(var(--top)+0.75rem)] h-[calc(100dvh-var(--top)-1.5rem)] min-h-96")}</div>
                            </div>
                          ) : view === "table" ? (
                            <>
                              {addressBlock("max-w-3xl")}
                              {/* A sale opened from its pin, or from the sales of the address, has no row in the table: it is shown above. */}
                              {wide && panelOpen && selectedSaleIndex < 0 && <div className="mb-4 border-y border-line py-4">{saleDetail("column")}</div>}
                              <div aria-busy={querying} className={dimmed ? "opacity-60" : undefined}>
                                <SaleTable sales={sales} columns={shownColumns} sort={sort} selected={selectedKey} onToggle={toggleSale} detail={saleDetail("row")}
                                  onSort={(next) => { setSort(next); setPage(0); void runDetailsQuery(0, appliedFilters, next); }} />
                              </div>
                              {pager}
                            </>
                          ) : view === "map" ? (
                            <>
                              {addressBlock("max-w-3xl")}
                              <div className={`grid gap-5 ${beside ? "lg:grid-cols-[minmax(0,1fr)_28rem]" : ""}`}>
                                {mapOrNot(wide ? "h-[calc(100dvh-var(--top)-6rem)] min-h-96" : "h-[70dvh] min-h-80")}
                                {beside && <div className="h-[calc(100dvh-var(--top)-6rem)] min-h-96 overflow-y-auto pr-1">{saleDetail("column")}</div>}
                              </div>
                              {pager}
                            </>
                          ) : <>{addressBlock()}{saleRows}{pager}</>}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[96rem] flex-wrap items-baseline justify-between gap-x-8 gap-y-2 px-4 py-5 text-sm text-ink-2 lg:px-8">
          <p>
            Source : <a className="link" href={DVF_SOURCE} target="_blank" rel="noreferrer">Demandes de valeurs foncières</a> (DGFiP) et{" "}
            <a className="link" href={POSITIONS_SOURCE} target="_blank" rel="noreferrer">DVF géolocalisées</a> (Etalab), Licence Ouverte 2.0.{published ? ` Données du ${published}.` : ""}
          </p>
          <button type="button" className="link no-print" onClick={() => setMethodOpen(true)}>Méthode et limites</button>
        </div>
      </footer>

      <FilterSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} onChange={setFilter} onApply={() => applyFilters()} onReset={() => setFilters(placeFilters())}
        pending={pending} querying={querying} searched={hasSearched} aroundAddress={isLocated(place)} departments={departments} department={place?.department ?? department}
        onDepartment={(code) => { clearPlace(); setDepartment(code); }} problem={filterProblem} wide={wide} />
      <Sheet open={!wide && panelOpen} onClose={closeSale} title="Vente" full>{saleDetail("sheet")}</Sheet>
      <Method open={methodOpen} onClose={() => setMethodOpen(false)} wide={wide} years={coveredYears} published={published} since={since} coverage={geographyCoverage} />
    </div>
  );
}

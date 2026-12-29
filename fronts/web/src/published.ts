/** The files published for the site: what they contain and how they are read. */

/** Figures of one commune, or of the country, for one year. */
export type Kpi = {
  commune: string;
  insee_code: string;
  code_postal?: string;
  department: string;
  year: number;
  transaction_count: number;
  median_price?: number | null;
  median_price_per_m2?: number | null;
  p25_price_per_m2?: number | null;
  p75_price_per_m2?: number | null;
  median_surface?: number | null;
};

/** A commune or a cadastral section of the published list, or an address found by the address service. */
export type Place = {
  label: string;
  kind: "commune" | "section";
  insee_code: string;
  department: string;
  code_postal?: string;
  section?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  municipality?: boolean; // Answer of the address service for the commune itself, not for one of its addresses.
};

export type Manifest = {
  contract_version: string;
  generated_at: string;
  kpis: string;
  search_index: string;
  departments: Record<string, { details: string | Record<string, string>; sections?: string }>;
  kpi_files?: Record<string, string>;
  places?: string; // Every commune and section of every year, in one file.
  trends?: Record<string, string>; // By department: the figures of its communes, and of the country, for every year.
  snapshots?: Record<string, { version: number; source_name?: string; details: Record<string, string> }>;
  geography?: Record<string, {
    version: number;
    period: string;
    details: Record<string, string>;
    coverage: { total_rows: number; rows_with_parcel: number; rows_with_coordinates: number; coverage_rate: number };
  }>;
  geography_source?: { name: string; url: string; license: string };
};

export type ExportData = {
  national?: Kpi[];
  departments?: Kpi[];
  communes?: Kpi[];
};

/** Message shown when the data files are not there yet. */
export const NOT_PUBLISHED = "Les données ne sont pas encore publiées.";

export async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(response.status === 404 || response.status === 503
    ? NOT_PUBLISHED
    : "Les données n’ont pas pu être chargées. Rechargez la page pour réessayer.");
  if (path.endsWith(".json.gz")) {
    if (typeof DecompressionStream === "undefined") throw new Error("Ce navigateur est trop ancien pour lire les données. Mettez-le à jour, ou utilisez-en un autre.");
    const body = response.body?.pipeThrough(new DecompressionStream("gzip"));
    if (!body) throw new Error("Les données reçues sont vides. Rechargez la page pour réessayer.");
    return JSON.parse(await new Response(body).text()) as T;
  }
  return response.json() as Promise<T>;
}

/** "S1" or "S2" when only half of the year is published. */
function halfYear(manifest: Manifest | null, year: number | string) {
  const name = manifest?.snapshots?.[String(year)]?.source_name ?? "";
  return name.match(/(?:^|[-_])(S[12])(?:[-_.]|$)/i)?.[1]?.toUpperCase() ?? "";
}

/** "2026 S1": short, for the axis of a chart. */
export function publishedPeriod(manifest: Manifest | null, year: number | string) {
  const half = halfYear(manifest, year);
  return half ? `${year} ${half}` : String(year);
}

/** "2026 (janvier à juin)": for a list of years and for sentences. */
export function yearLabel(manifest: Manifest | null, year: number | string) {
  const half = halfYear(manifest, year);
  return half === "S1" ? `${year} (janvier à juin)` : half === "S2" ? `${year} (juillet à décembre)` : String(year);
}

/** "2021-07-01": first day of a published year, of which the first or the second half may be missing. */
export const firstDay = (manifest: Manifest | null, year: number | string) => `${year}-${halfYear(manifest, year) === "S2" ? "07" : "01"}-01`;

/** "2021-07-01": first day with a published position. Empty when no parcel has one. */
export function firstPositionDay(manifest: Manifest | null) {
  const [first] = Object.keys(manifest?.geography ?? {}).sort();
  if (!first) return "";
  return `${first}-${/S2$/i.test(manifest?.geography?.[first]?.period ?? "") ? "07" : "01"}-01`;
}

/** "juillet 2021", from the first day of a half year. */
const monthOf = (day: string) => day ? `${day.slice(5, 7) === "07" ? "juillet" : "janvier"} ${day.slice(0, 4)}` : "";

/** "juillet 2021": since when parcels have a published position. Empty when none has. */
export const positionsSince = (manifest: Manifest | null) => monthOf(firstPositionDay(manifest));

/** "janvier 2014": the first month of the published sales, those of one department when it is named. Empty when no year is published. */
export function salesSince(manifest: Manifest | null, department = "") {
  const details = manifest?.departments[department]?.details;
  const [first] = Object.keys(details && typeof details !== "string" ? details : manifest?.kpi_files ?? {}).sort();
  return first ? monthOf(firstDay(manifest, first)) : "";
}

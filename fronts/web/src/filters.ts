/** Filters of the sale search: checks, query conditions and readable labels. No browser code here. */
import { area, day, distance, money } from "./format.ts";
import { NATURES, PROPERTY_TYPES, STREET_TYPES, nearCondition, type Conditions } from "./sales.ts";

export type Filters = {
  from: string;
  to: string;
  minPrice: string;
  maxPrice: string;
  minSurface: string;
  maxSurface: string;
  minLand: string;
  maxLand: string;
  rooms: string;
  localType: string;
  mutation: string;
  postalCode: string;
  address: string;
  radius: string; // Metres around the located address; empty for none.
};

/**
 * Every key is also a parameter of the page address, under the same name. The department is not a
 * filter: it is the place shown, kept in one state only, so that the title and the search cannot differ.
 */
export const EMPTY_FILTERS: Filters = {
  from: "", to: "", minPrice: "", maxPrice: "", minSurface: "", maxSurface: "", minLand: "", maxLand: "",
  rooms: "", localType: "", mutation: "", postalCode: "", address: "", radius: "",
};

export const RADII = [150, 300, 500, 1000];
export const DEFAULT_RADIUS = "300";

export const quoteSql = (value: string) => value.replaceAll("'", "''");
/** A day that exists: "2024-02-30" would stop the query engine. */
export function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function sqlNumber(value: string) {
  if (!value.trim()) return ""; // Number("") is 0, which would turn an empty filter into a limit.
  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0 ? String(parsed) : "";
}

/** Message for the first value that cannot be used, or an empty text. */
export function validateFilters(filters: Filters) {
  if (filters.from && !isDate(filters.from)) return "La date de début est invalide.";
  if (filters.to && !isDate(filters.to)) return "La date de fin est invalide.";
  if (filters.from && filters.to && filters.from > filters.to) return "La date de début doit précéder la date de fin.";
  const ranges = [
    ["le prix", filters.minPrice, filters.maxPrice],
    ["la surface bâtie", filters.minSurface, filters.maxSurface],
    ["la surface du terrain", filters.minLand, filters.maxLand],
  ] as const;
  for (const [label, minimum, maximum] of ranges) {
    for (const value of [minimum, maximum]) {
      if (value && sqlNumber(value) === "") return `Valeur incorrecte pour ${label} : saisissez un nombre positif.`;
    }
    if (minimum && maximum && Number(minimum.replace(",", ".")) > Number(maximum.replace(",", "."))) {
      return `La valeur minimale de ${label} doit être inférieure à sa valeur maximale.`;
    }
  }
  if (filters.postalCode && !/^\d{5}$/.test(filters.postalCode.trim())) return "Saisissez un code postal à cinq chiffres.";
  return "";
}

/* ---------- Addresses ---------- */

/** "Cours de l’Argonne" → "COURS DE L ARGONNE": how DVF writes street names. */
export const plainText = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

export const STREET_WORDS = new Set(Object.entries(STREET_TYPES).flatMap(([short, long]) => [short, plainText(long)]));
const REPEATS = new Set(["B", "BIS", "T", "TER", "Q", "QUATER"]);
const STREET_SQL = "regexp_replace(upper(strip_accents(coalesce(voie, ''))), '[^A-Z0-9]+', ' ', 'g')";

/**
 * Condition on one row for an address typed by a visitor or returned by the address service.
 * DVF keeps the number, the street type (abbreviated: "CRS", "AV") and the street name in three fields,
 * without accents or apostrophes. The number and the name are compared; the type is left out, so
 * "66 cours de l'Argonne" finds "66 CRS DE L ARGONNE". `wholeStreet` leaves the number out too.
 */
export function addressCondition(value: string, wholeStreet = false) {
  const words = plainText(value).split(" ").filter(Boolean);
  const number = /^\d+$/.test(words[0] ?? "") ? Number(words.shift()) : null;
  if (number !== null && REPEATS.has(words[0] ?? "")) words.shift(); // Any "bis" or "ter" of that number is shown.
  if (words.length > 1 && STREET_WORDS.has(words[0])) words.shift();
  const parts: string[] = [];
  if (number !== null && !(wholeStreet && words.length)) parts.push(`TRY_CAST(no_voie AS INTEGER) = ${number}`);
  if (words.length) parts.push(`${STREET_SQL} LIKE '%${words.join(" ")}%'`);
  return parts.length ? `(${parts.join(" AND ")})` : "FALSE";
}

/* ---------- Conditions ---------- */

export type Scope = {
  place: { insee_code: string; kind: string; section?: string } | null;
  department: string; // "all" for the whole country.
  year: string; // "all" for every year.
};

/**
 * `sale` values are the same on every row of a sale; `row` conditions must hold on one row, and the
 * whole sale is then shown; `totals` apply to the surfaces shown in the list.
 * `nearParcels`: parcels around the chosen address. The search then follows the distance, across
 * communes, instead of the text of the address. `wholeStreet`: the distance was asked for a year
 * without positions, so the street of the address is searched, whatever the number.
 */
export function buildConditions(filters: Filters, scope: Scope, nearParcels: string[] | null = null, wholeStreet = false): Conditions {
  const conditions: Conditions = { sale: [], row: [], totals: [] };
  const { place, year } = scope;
  if (place && !nearParcels) conditions.sale.push(`insee_code = '${quoteSql(place.insee_code)}'`);
  if (place?.kind === "section" && place.section) {
    conditions.row.push(`concat(coalesce(nullif(prefixe_section, ''), ''), coalesce(section, '')) = '${quoteSql(place.section)}'`);
  }
  if (scope.department !== "all") conditions.sale.push(`code_departement = '${quoteSql(scope.department)}'`);
  // The source drops the leading zero of postcodes.
  if (filters.postalCode.trim()) conditions.row.push(`lpad(code_postal, 5, '0') = '${quoteSql(filters.postalCode.trim())}'`);
  if (nearParcels) conditions.row.push(nearCondition(nearParcels));
  else if (filters.address.trim()) conditions.row.push(addressCondition(filters.address, wholeStreet));
  if (filters.from && isDate(filters.from)) conditions.sale.push(`date_mutation >= DATE '${filters.from}'`);
  if (filters.to && isDate(filters.to)) conditions.sale.push(`date_mutation <= DATE '${filters.to}'`);
  if (year !== "all" && /^\d{4}$/.test(year)) conditions.sale.push(`EXTRACT(YEAR FROM date_mutation) = ${Number(year)}`);
  if (sqlNumber(filters.minPrice)) conditions.sale.push(`valeur_fonciere >= ${sqlNumber(filters.minPrice)}`);
  if (sqlNumber(filters.maxPrice)) conditions.sale.push(`valeur_fonciere <= ${sqlNumber(filters.maxPrice)}`);
  if (sqlNumber(filters.minSurface)) conditions.totals.push(`built >= ${sqlNumber(filters.minSurface)}`);
  if (sqlNumber(filters.maxSurface)) conditions.totals.push(`built <= ${sqlNumber(filters.maxSurface)}`);
  if (sqlNumber(filters.minLand)) conditions.totals.push(`land >= ${sqlNumber(filters.minLand)}`);
  if (sqlNumber(filters.maxLand)) conditions.totals.push(`land <= ${sqlNumber(filters.maxLand)}`);
  if (filters.rooms && /^\d+$/.test(filters.rooms)) {
    conditions.row.push(filters.rooms === "6" ? "nombre_pieces_principales >= 6" : `nombre_pieces_principales = ${Number(filters.rooms)}`);
  }
  if (filters.localType) conditions.row.push(`type_local = '${quoteSql(filters.localType)}'`);
  if (filters.mutation) conditions.sale.push(`nature_mutation = '${quoteSql(filters.mutation)}'`);
  return conditions;
}

/* ---------- Labels ---------- */

/** An applied filter as the visitor reads it. Removing it empties `keys`. */
export type FilterTag = { keys: Array<keyof Filters>; label: string };

const amount = (value: string) => Number(value.replace(",", "."));
function range(name: string, minimum: string, maximum: string, write: (value: number) => string) {
  if (minimum && maximum) return `${name} : de ${write(amount(minimum))} à ${write(amount(maximum))}`;
  return minimum ? `${name} : ${write(amount(minimum))} ou plus` : `${name} : ${write(amount(maximum))} au plus`;
}

export function filterTags(filters: Filters): FilterTag[] {
  const tags: FilterTag[] = [];
  const add = (keys: Array<keyof Filters>, label: string) => { if (keys.some((key) => filters[key])) tags.push({ keys: keys.filter((key) => filters[key]), label }); };
  add(["localType"], PROPERTY_TYPES.find(([value]) => value === filters.localType)?.[1] ?? filters.localType);
  add(["rooms"], filters.rooms === "6" ? "6 pièces ou plus" : `${filters.rooms} pièce${filters.rooms === "1" ? "" : "s"}`);
  add(["minPrice", "maxPrice"], range("Prix", filters.minPrice, filters.maxPrice, money));
  add(["minSurface", "maxSurface"], range("Surface bâtie", filters.minSurface, filters.maxSurface, area));
  add(["minLand", "maxLand"], range("Terrain", filters.minLand, filters.maxLand, area));
  add(["from", "to"], filters.from && filters.to ? `Du ${day(filters.from)} au ${day(filters.to)}`
    : filters.from ? `À partir du ${day(filters.from)}` : `Jusqu’au ${day(filters.to)}`);
  add(["mutation"], NATURES.find(([value]) => value === filters.mutation)?.[1] ?? filters.mutation);
  add(["postalCode"], `Code postal ${filters.postalCode}`);
  if (filters.radius) add(["radius"], `À moins de ${distance(Number(filters.radius))} de l’adresse`);
  else add(["address"], `Adresse : ${filters.address.replaceAll("'", "’")}`);
  return tags;
}

/** Number of applied filters, for the button that opens them on a phone. */
export const filterCount = (filters: Filters) => filterTags(filters).length;

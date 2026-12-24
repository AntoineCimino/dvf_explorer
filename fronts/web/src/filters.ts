/** Filters of the sale search: checks, query conditions and readable labels. No browser code here. */
import { area, day, distance, money } from "./format.ts";
import { NATURES, PROPERTY_TYPES, STREET_TYPES, nearCommunes, nearCondition, type Conditions } from "./sales.ts";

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

/* ---------- The sales at one address ---------- */

/** Words DVF shortens inside street names. Both names are spelled out before they are compared. */
const SPELLED = new Map([["ST", "SAINT"], ["STE", "SAINTE"], ["MAL", "MARECHAL"], ["GAL", "GENERAL"], ["GEN", "GENERAL"], ["PROF", "PROFESSEUR"], ["DR", "DOCTEUR"],
  ["PDT", "PRESIDENT"], ["CDT", "COMMANDANT"], ["LT", "LIEUTENANT"], ["COL", "COLONEL"]]);
const spelled = (words: string[]) => words.map((word) => SPELLED.get(word) ?? word);
const REPEAT_LETTERS: Record<string, string> = { BIS: "B", TER: "T", QUATER: "Q" };
/** The street types a typed word stands for: "CHEMIN" is written "CHE" or "CHEM". */
const typesOf = (word: string) => Object.entries(STREET_TYPES).filter(([short, long]) => short === word || plainText(long) === word).map(([short]) => short);

/** A row as DVF writes its address, in SQL: the number, the repeat, the street type, and the street name written plainly and spelled out. */
export const ROW_ADDRESS = {
  number: "TRY_CAST(no_voie AS INTEGER)",
  repeat: "regexp_replace(upper(coalesce(btq, '')), '[^A-Z0-9]+', '', 'g')", // A few rows carry "-" or "." there: no repeat.
  type: "upper(trim(coalesce(type_voie, '')))",
  name: [...SPELLED].reduce((sql, [short, long]) => `regexp_replace(${sql}, '\\b${short}\\b', '${long}', 'g')`, `trim(${STREET_SQL})`),
  cut: "length(voie) >= 26", // DVF cuts a street name at 26 characters.
};

/** One way to read a typed address: its repeat, the street types its first word stands for, and the street name without (`name`) and with (`full`) that word. */
export type AddressReading = { repeat: string; types: string[] | null; name: string; full: string };

/**
 * What an address typed by a visitor or returned by the address service says. Null without a number or a street.
 * "12 B rue…" names a repeat and "12 L’Hermitage" does not: a single letter after the number is read both ways.
 */
export function readAddress(value: string): { number: number; readings: AddressReading[] } | null {
  const words = plainText(value).split(" ").filter(Boolean);
  const [, digits, glued] = /^(\d+)([A-Z]*)$/.exec(words.shift() ?? "") ?? [];
  if (!digits) return null;
  const starts: Array<[string, string[]]> = glued ? [[REPEAT_LETTERS[glued] ?? glued, words]]
    : REPEAT_LETTERS[words[0]] ? [[REPEAT_LETTERS[words[0]], words.slice(1)]]
    : /^[A-Z0-9]$/.test(words[0] ?? "") && words.length > 1 ? [[words[0], words.slice(1)], ["", words]]
    : [["", words]];
  const readings = starts.flatMap(([repeat, rest]): AddressReading[] => {
    if (!rest.length) return [];
    const full = spelled(rest).join(" ");
    // "ROND POINT" before "ROND". A street word alone is a name: "12 Cours".
    const size = [2, 1].find((length) => rest.length > length && STREET_WORDS.has(rest.slice(0, length).join(" ")));
    return [size ? { repeat, types: typesOf(rest.slice(0, size).join(" ")), name: spelled(rest.slice(size)).join(" "), full } : { repeat, types: null, name: full, full }];
  });
  return readings.length ? { number: Number(digits), readings } : null;
}

/**
 * The rule that tells whether a row is AT a typed address, on SQL values: those of one address for the page,
 * columns for the check that tries every address of a department. The repeat is the same; and the row is written
 * exactly like the typed text, or its street type is the typed one (or missing) and its name is the typed name,
 * alone or with its street word ("ALLEE DES CHENES" is sometimes a name), or the start of it when DVF cut the name.
 */
export function addressRuleSql(typed: { repeat: string; types: string | null; name: string; full: string }, row = ROW_ADDRESS) {
  const named = (name: string) => `${row.name} = ${name} OR (${row.cut} AND starts_with(${name}, ${row.name}))`;
  const typeAgrees = typed.types === null ? "" : `(${typed.types} IS NULL OR ${row.type} = '' OR list_contains(${typed.types}, ${row.type})) AND `;
  return `(${row.repeat} = ${typed.repeat} AND (trim(${row.type} || ' ' || ${row.name}) = ${typed.full}
    OR (${typeAgrees}(${named(typed.name)}${typed.name === typed.full ? "" : ` OR ${named(typed.full)}`}))))`;
}

const sqlText = (value: string) => `'${quoteSql(value)}'`;

/**
 * Condition on one row: it is at this address, not only in its street. By its text, in the commune `insee`; or,
 * given the parcels around the point of the address (`nearParcels`), by its number on one of them, in a street
 * whose name ends with the same word: the address service and DVF do not always write a street the same way.
 * Inside a CASE, so that the names are compared for the rows of that number only.
 */
export function atAddressCondition(value: string, insee: string, nearParcels: string[] = [], row = ROW_ADDRESS) {
  const typed = readAddress(value);
  if (!typed) return "FALSE";
  const byText = typed.readings.map((reading) => addressRuleSql({ repeat: sqlText(reading.repeat),
    types: reading.types && `[${reading.types.map(sqlText).join(", ")}]`, name: sqlText(reading.name), full: sqlText(reading.full) }, row));
  const lastWords = [...new Set(typed.readings.map((reading) => `(${row.repeat} = ${sqlText(reading.repeat)} AND regexp_extract(${row.name}, '[A-Z0-9]+$') = ${sqlText(reading.name.split(" ").at(-1) ?? "")})`))];
  const byPlace = nearParcels.length ? ` OR ((${lastWords.join(" OR ")}) AND ${nearCondition(nearParcels)})` : "";
  return `(CASE WHEN ${row.number} = ${typed.number} THEN (insee_code = ${sqlText(insee)} AND (${byText.join(" OR ")}))${byPlace} ELSE FALSE END)`;
}

/* ---------- Conditions ---------- */

export type Scope = {
  place: { insee_code: string; kind: string; section?: string; address?: string } | null;
  department: string; // "all" for the whole country.
  year: string; // "all" for every year.
};

/**
 * `sale` values are the same on every row of a sale; `row` conditions must hold on one row, and the
 * whole sale is then shown; `totals` apply to the surfaces shown in the list.
 * `nearParcels`: parcels around the chosen address. The search then follows the distance, across
 * communes, instead of the text of the address; the sales at the address itself (`place.address`) are
 * added, found by its text: before the first positions, their parcel may have none.
 * `wholeStreet`: the distance was asked where no parcel has a position, so the street of the address
 * is searched, whatever the number.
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
  if (nearParcels) {
    const atAddress = place?.address ? atAddressCondition(place.address, place.insee_code) : "FALSE";
    conditions.row.push(atAddress === "FALSE" ? nearCondition(nearParcels) : `(${nearCondition(nearParcels)} OR ${atAddress})`);
    const communes = atAddress === "FALSE" || !place ? [] : [place.insee_code];
    if (nearParcels.length || communes.length) conditions.sale.push(nearCommunes(nearParcels, communes));
  } else if (filters.address.trim()) conditions.row.push(addressCondition(filters.address, wholeStreet));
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

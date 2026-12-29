/**
 * Rules that turn DVF source rows into sales. No browser code here: see tests/sales.test.ts.
 *
 * DVF publishes one row per property, parcel and land use, each repeating the full price, and no
 * sale identifier. Rows with the same date, nature, price and commune are shown as one sale.
 * Checked on 2024 against the identifiers computed by Etalab: 0.8% of the groups merge different
 * sales, and 1.1% of the sales are split because they cover several communes.
 */

export type Row = Record<string, unknown>;

export type Unit = {
  type: string;
  count: number;
  rooms: number | null;
  surface: number | null;
  address: string;
  parcel: string;
  lots: string[];
};

export type Sale = {
  key: string;
  rows: Row[];
  date: string;
  nature: string;
  price: number | null;
  commune: string;
  insee: string;
  addresses: string[];
  label: string;
  units: Unit[];
  rooms: number | null;
  surface: number | null;
  carrez: number | null;
  land: number | null;
  pricePerM2: number | null;
  latitude: number | null;
  longitude: number | null;
  parcelKey: string | null; // The parcel where its pin is, as the published positions name it.
};

export const SALE_FIELD_LABELS = [
  ["no_disposition", "Disposition"],
  ["date_mutation", "Date de la transaction"],
  ["nature_mutation", "Nature de la transaction"],
  ["valeur_fonciere", "Valeur foncière"],
  ["no_voie", "Numéro de voie"],
  ["btq", "Indice de répétition"],
  ["type_voie", "Type de voie"],
  ["code_voie", "Code voie"],
  ["voie", "Voie"],
  ["code_postal", "Code postal"],
  ["commune", "Commune"],
  ["code_departement", "Département"],
  ["code_commune", "Code commune"],
  ["insee_code", "Code INSEE"],
  ["prefixe_section", "Préfixe de section"],
  ["section", "Section cadastrale"],
  ["no_plan", "Numéro de plan"],
  ["no_volume", "Numéro de volume"],
  ["lot_1", "Lot 1"], ["carrez_1", "Surface Carrez du lot 1"],
  ["lot_2", "Lot 2"], ["carrez_2", "Surface Carrez du lot 2"],
  ["lot_3", "Lot 3"], ["carrez_3", "Surface Carrez du lot 3"],
  ["lot_4", "Lot 4"], ["carrez_4", "Surface Carrez du lot 4"],
  ["lot_5", "Lot 5"], ["carrez_5", "Surface Carrez du lot 5"],
  ["nombre_lots", "Nombre de lots"],
  ["code_type_local", "Code du type de local"],
  ["type_local", "Type de local"],
  ["surface_reelle_bati", "Surface réelle bâtie"],
  ["nombre_pieces_principales", "Pièces principales"],
  ["code_nature_culture", "Code nature de culture"],
  ["nature_culture", "Nature de culture"],
  ["nature_culture_speciale", "Nature de culture spéciale"],
  ["surface_terrain", "Surface du terrain"],
] as const;

/** Identifies one source row. Links shared before sales were grouped use it: do not change it. */
export const SOURCE_ROW_KEY_SQL = `sha256(to_json(struct_pack(${SALE_FIELD_LABELS.map(([key]) => `${key} := ${key}`).join(", ")})))`;

/**
 * Identifies the parcel of a deed. The first links to a sale used it, and the published files held it, for half of
 * their weight: it is worked out for these links only. The same text as those files had, to the letter: do not change it.
 */
const keyPart = (column: string) => {
  const value = `lower(regexp_replace(nfc_normalize(trim(coalesce(CAST(${column} AS VARCHAR), ''))), '\\s+', ' ', 'g'))`;
  const decimal = `CAST(try_cast(replace(${value}, ',', '.') AS DECIMAL(38,10)) AS VARCHAR)`;
  return `CASE WHEN regexp_full_match(${value}, '-?[0-9]+([,.][0-9]+)?') THEN regexp_replace(regexp_replace(${decimal}, '0+$', ''), '\\.$', '') ELSE ${value} END`;
};
export const MUTATION_KEY_SQL = `sha256(concat('["', concat_ws('","', ${["date_mutation", "insee_code", "no_disposition", "code_departement", "prefixe_section", "section", "no_plan"].map(keyPart).join(", ")}), '"]'))`;

// Without a price, only rows of the same address and parcel are put together.
const NO_PRICE_SQL = "CASE WHEN valeur_fonciere IS NULL THEN concat_ws(' ', no_voie, voie, section, no_plan) END";
const GROUP_SQL = `date_mutation, nature_mutation, valeur_fonciere, insee_code, ${NO_PRICE_SQL}`;
export const SALE_KEY_SQL = `md5(concat_ws('|', CAST(date_mutation AS VARCHAR), coalesce(nature_mutation, ''),
  coalesce(CAST(valeur_fonciere AS VARCHAR), ''), insee_code, coalesce(${NO_PRICE_SQL}, '')))`;

const text = (value: unknown) => String(value ?? "").trim();
const isBuilding = (type: string) => type !== "" && type !== "Dépendance";

/* ---------- Labels ---------- */

/** Value in the data, label on the page. */
export const PROPERTY_TYPES: Array<[string, string]> = [
  ["Maison", "Maison"], ["Appartement", "Appartement"], ["Dépendance", "Dépendance (cave, parking…)"],
  ["Local industriel. commercial ou assimilé", "Local commercial ou industriel"],
];
export const NATURES: Array<[string, string]> = [
  ["Vente", "Vente"], ["Vente en l'état futur d'achèvement", "Vente en l’état futur d’achèvement (VEFA)"],
  ["Vente terrain à bâtir", "Vente de terrain à bâtir"], ["Adjudication", "Adjudication"],
  ["Expropriation", "Expropriation"], ["Echange", "Échange"],
];
const FORMER_VALUES: Record<string, string> = {
  "Local industriel, commercial ou assimilé": "Local industriel. commercial ou assimilé",
  "Vente en l’état futur d’achèvement": "Vente en l'état futur d'achèvement",
  "Vente de terrain à bâtir": "Vente terrain à bâtir",
  "Échange": "Echange",
};
/** Links shared before the labels were separated from the data values carry the label. */
export const currentValue = (value: string) => FORMER_VALUES[value] ?? value;
export const natureLabel = (value: string) => NATURES.find(([key]) => key === value)?.[1] ?? value;

const LAND_USES: Record<string, string> = {
  AB: "terrain à bâtir", AG: "terrain d’agrément", B: "bois", BF: "futaie feuillue", BM: "futaie mixte",
  BO: "oseraie", BP: "peupleraie", BR: "futaie résineuse", BS: "taillis sous futaie", BT: "taillis",
  CA: "carrière", CH: "chemin de fer", E: "eau", J: "jardin", L: "lande", LB: "lande boisée", P: "pré",
  PA: "pâture", PC: "pacage", PE: "pré d’embouche", PH: "herbage", PP: "pré planté", S: "sol", T: "terre",
  TP: "terre plantée", VE: "verger", VI: "vigne",
};
export const landUse = (code: unknown) => LAND_USES[text(code)] ?? text(code);

/** Street types as DVF abbreviates them, and as they are read. */
export const STREET_TYPES: Record<string, string> = {
  ALL: "allée", AV: "avenue", BD: "boulevard", CAMI: "cami", CHE: "chemin", CHEM: "chemin", CHS: "chaussée",
  CITE: "cité", CLOS: "clos", COR: "corniche", COTE: "côte", COUR: "cour", CRS: "cours", CTRE: "centre", DOM: "domaine",
  ESP: "esplanade", FG: "faubourg", GAL: "galerie", HAM: "hameau", HLM: "HLM", IMP: "impasse", LOT: "lotissement",
  MAIL: "mail", MTE: "montée", PARC: "parc", PAS: "passage", PASS: "passage", PL: "place", PLAN: "plan",
  PROM: "promenade", PTE: "porte", QUA: "quartier", QUAI: "quai", RES: "résidence", RLE: "ruelle",
  RPT: "rond-point", RTE: "route", RUE: "rue", SEN: "sentier", SQ: "square", TRA: "traverse", VLA: "villa",
  VOIE: "voie", VEN: "venelle", ZA: "ZA", ZAC: "ZAC", ZI: "ZI",
};
const SMALL_WORDS = new Set(["a", "au", "aux", "d", "de", "des", "du", "en", "et", "l", "la", "le", "les", "lès", "sous", "sur"]);

/** "DU GENERAL LECLERC" → "du General Leclerc". The source has no accents, so none are guessed. */
export function properCase(value: unknown, startsSentence = false) {
  let first = startsSentence;
  return text(value).toLowerCase().replace(/[\p{L}\p{N}]+/gu, (word) => {
    const keep = !first && SMALL_WORDS.has(word);
    first = false;
    return keep || /^\d/.test(word) ? word : word[0].toUpperCase() + word.slice(1);
  }).replace(/(^|[ -])([ld])[ '](?=[aeiouyh])/giu, "$1$2’");
}

/** "PARIS 07" → "Paris 7e". */
export const cityName = (value: unknown) => properCase(value, true)
  .replace(/^(Paris|Lyon|Marseille) 0?(\d+)$/, (_, city, number) => `${city} ${number}${number === "1" ? "er" : "e"}`);

/**
 * A place of the published list as it is read: "BORDEAUX · section BY" → "Bordeaux, section BY",
 * "AIGUILLON-SUR-MER (L')" → "L’Aiguillon-sur-Mer". An address returned by the address service is
 * already written properly: its words are kept as they are.
 */
export function placeName(label: string) {
  const [city, section] = label.split(" · section ");
  // From the address service: only the typography of the site is applied ("66 Cours de l’Argonne, 33000 Bordeaux").
  if (city !== city.toUpperCase()) return label.replaceAll("'", "’").replace(/([^,]) (\d{5}) (?=\S)/, "$1, $2 ");
  const name = cityName(city.replace(/^(.+?) \((L'|LE|LA|LES)\)$/, (_, rest, article) => article.endsWith("'") ? `${article}${rest}` : `${article} ${rest}`));
  return section ? `${name}, section ${section}` : name;
}

export function postcode(value: unknown) {
  const code = text(value);
  return /^\d{4}$/.test(code) ? `0${code}` : code;
}

export function street(row: Row) {
  const type = text(row.type_voie);
  const repeated = type === "GR" && text(row.voie).toUpperCase().startsWith("GRANDE");
  const name = properCase(row.voie, !type || repeated);
  return [text(row.no_voie), text(row.btq), repeated ? "" : STREET_TYPES[type] ?? type, name].filter(Boolean).join(" ");
}

export function address(row: Row) {
  const city = [postcode(row.code_postal), cityName(row.commune)].filter(Boolean).join(" ");
  return [street(row), city].filter(Boolean).join(", ");
}

/* ---------- Grouping ---------- */

const decimal = (value: unknown) => {
  if (value == null || text(value) === "") return null;
  const parsed = typeof value === "number" ? value : Number(text(value).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
};
/** "EC 58": a parcel as the page writes it. */
export const parcelName = (row: Row) => [row.prefixe_section, row.section, row.no_plan].map(text).filter(Boolean).join(" ");
/** The order of the query engine for parcel keys: character by character, whatever the language of the device. */
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const LOTS = [1, 2, 3, 4, 5] as const;
/** The lot numbers of one row: five at most are published. */
export const lotsOf = (row: Row) => LOTS.map((index) => text(row[`lot_${index}`])).filter(Boolean);
const total = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) * 100) / 100 : null;

/**
 * A property is repeated once per land use of its parcel. Two rows with the same property and the
 * same land use are therefore two properties; with different land uses, they are the same one.
 */
function units(rows: Row[]): Unit[] {
  const found = new Map<string, { row: Row; perLand: Map<string, number> }>();
  for (const row of rows) {
    if (!text(row.type_local)) continue;
    const id = JSON.stringify([parcelName(row), row.type_local, row.surface_reelle_bati, row.nombre_pieces_principales,
      row.no_voie, row.btq, row.voie, ...LOTS.map((index) => row[`lot_${index}`])].map(text));
    const land = JSON.stringify([row.nature_culture, row.nature_culture_speciale, row.surface_terrain].map(text));
    const unit = found.get(id) ?? { row, perLand: new Map() };
    unit.perLand.set(land, (unit.perLand.get(land) ?? 0) + 1);
    found.set(id, unit);
  }
  const rank = (unit: Unit) => (isBuilding(unit.type) ? 0 : 1);
  return [...found.values()].map(({ row, perLand }): Unit => ({
    type: text(row.type_local),
    count: Math.max(...perLand.values()),
    rooms: decimal(row.nombre_pieces_principales) || null,
    surface: decimal(row.surface_reelle_bati) || null,
    address: address(row),
    parcel: parcelName(row),
    lots: lotsOf(row),
  })).sort((left, right) => rank(left) - rank(right) || (right.surface ?? 0) - (left.surface ?? 0));
}

const SHORT_TYPES: Record<string, [string, string]> = {
  "Local industriel. commercial ou assimilé": ["Local commercial ou industriel", "locaux commerciaux ou industriels"],
};
function describe(list: Unit[], rows: Row[]) {
  const counts = new Map<string, number>();
  for (const unit of list) counts.set(unit.type, (counts.get(unit.type) ?? 0) + unit.count);
  if (!counts.size) {
    const uses = [...new Set(rows.map((row) => landUse(row.nature_culture)).filter(Boolean))];
    return uses.length ? `Terrain (${uses.slice(0, 3).join(", ")}${uses.length > 3 ? "…" : ""})`
      : text(rows[0].nature_mutation).startsWith("Vente en l'état futur") ? "Bien neuf, type non publié" : "Bien non précisé";
  }
  const label = [...counts].map(([type, count]) => {
    const [one, many] = SHORT_TYPES[type] ?? [type, `${type.toLowerCase()}s`];
    return count === 1 ? one.toLowerCase() : `${count} ${many}`;
  }).join(" + ");
  return label[0].toUpperCase() + label.slice(1);
}

export function buildSale(key: string, rows: Row[]): Sale {
  const list = units(rows);
  const buildings = list.filter((unit) => isBuilding(unit.type));
  const buildingCount = buildings.reduce((sum, unit) => sum + unit.count, 0);
  const lands = new Map<string, number>();
  const carrez = new Map<string, number>();
  for (const row of rows) {
    const land = decimal(row.surface_terrain);
    if (land) lands.set(JSON.stringify([parcelName(row), text(row.nature_culture), text(row.nature_culture_speciale), land]), land);
    for (const index of LOTS) {
      const surface = decimal(row[`carrez_${index}`]);
      if (surface) carrez.set(JSON.stringify([parcelName(row), text(row[`lot_${index}`])]), surface);
    }
  }
  const surface = total(buildings.flatMap((unit) => unit.surface ? [unit.surface * unit.count] : []));
  const price = decimal(rows[0].valeur_fonciere);
  // The address of the main property first, then the others.
  const addresses = [...new Set([...list.map((unit) => unit.address), ...rows.map(address)])].filter(Boolean);
  // One pin per sale, on one of its parcels: one with a building first, then the smallest key. The same rule as `pinsSql`.
  const [located] = rows.filter((row) => decimal(row.latitude) !== null && decimal(row.longitude) !== null).sort((left, right) =>
    Number(isBuilding(text(right.type_local))) - Number(isBuilding(text(left.type_local))) || compare(text(left.parcel_key), text(right.parcel_key)));
  return {
    key, rows, units: list, addresses, surface, price,
    date: text(rows[0].date_mutation),
    nature: text(rows[0].nature_mutation),
    commune: cityName(rows[0].commune),
    insee: text(rows[0].insee_code),
    label: describe(list, rows),
    rooms: total(buildings.flatMap((unit) => unit.rooms ? [unit.rooms * unit.count] : [])),
    carrez: total([...carrez.values()]),
    land: total([...lands.values()]),
    // The price covers everything sold: per square metre, it only means something for one building.
    pricePerM2: buildingCount === 1 && surface && price ? price / surface : null,
    latitude: located ? decimal(located.latitude) : null,
    longitude: located ? decimal(located.longitude) : null,
    parcelKey: located ? text(located.parcel_key) || null : null,
  };
}

export function groupSales(rows: Row[], keys: string[]): Sale[] {
  const byKey = new Map<string, Row[]>(keys.map((key) => [key, []]));
  for (const row of rows) byKey.get(String(row.sale_key))?.push(row);
  return keys.flatMap((key) => {
    const found = byKey.get(key)!;
    return found.length ? [buildSale(key, found)] : [];
  });
}

/* ---------- Property types on the page ---------- */

/** One colour and one icon each. "other": outbuildings alone, several types, or a type DVF does not give. */
export type Kind = "flat" | "house" | "premises" | "land" | "other";
export const KINDS: Array<[Kind, string]> = [
  ["flat", "Appartement"], ["house", "Maison"], ["premises", "Local commercial ou industriel"], ["land", "Terrain"],
  ["other", "Dépendance, plusieurs types ou type non publié"],
];
/** Type of a building as DVF writes it. */
export const kindOfType = (type: string): Kind => type === "Appartement" ? "flat" : type === "Maison" ? "house" : "premises";

export function saleKind(sale: Sale): Kind {
  const types = new Set(sale.units.filter((unit) => isBuilding(unit.type)).map((unit) => unit.type));
  if (types.size > 1) return "other";
  if (types.size === 1) return kindOfType([...types][0]);
  return !sale.units.length && sale.rows.some((row) => text(row.nature_culture)) ? "land" : "other";
}

/** Metres between two points given as [latitude, longitude]. */
export function metresBetween([fromLatitude, fromLongitude]: [number, number], [toLatitude, toLongitude]: [number, number]) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const half = Math.sin(radians(toLatitude - fromLatitude) / 2) ** 2
    + Math.cos(radians(fromLatitude)) * Math.cos(radians(toLatitude)) * Math.sin(radians(toLongitude - fromLongitude) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(half));
}

/* ---------- Queries ---------- */

export type SortColumn = "date_mutation" | "address" | "commune" | "nature_mutation" | "type_local"
  | "nombre_pieces_principales" | "surface_reelle_bati" | "surface_terrain" | "valeur_fonciere" | "price_per_m2";
export const SORTS: SortColumn[] = ["date_mutation", "address", "commune", "nature_mutation", "type_local",
  "nombre_pieces_principales", "surface_reelle_bati", "surface_terrain", "valeur_fonciere", "price_per_m2"];
export type Sort = { column: SortColumn; direction: "ASC" | "DESC" };

/**
 * `sale`: conditions identical for all rows of a sale. `row`: conditions one row must meet.
 * `totals`: conditions on the totals shown in the list, `built` and `land`.
 */
export type Conditions = { sale: string[]; row: string[]; totals: string[] };

const where = (conditions: string[]) => conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
const having = (conditions: string[]) => conditions.length ? `HAVING bool_or(${conditions.join(" AND ")})` : "";

const PARCEL_SQL = "prefixe_section, section, no_plan";
const LAND_SQL = "nature_culture, nature_culture_speciale, surface_terrain";
const BUILDING_SQL = "coalesce(type_local, '') NOT IN ('', 'Dépendance')";
const SIMPLE_SORTS: Partial<Record<SortColumn, string>> = {
  date_mutation: "date_mutation",
  nature_mutation: "nature_mutation",
  valeur_fonciere: "valeur_fonciere",
  commune: "min(commune)",
  type_local: `coalesce(min(type_local) FILTER (WHERE ${BUILDING_SQL}), min(type_local))`,
  address: "min(voie || ' ' || lpad(coalesce(no_voie, ''), 6, '0'))",
};

const LOT_SQL = "lot_1, lot_2, lot_3, lot_4, lot_5";
const PROPERTY_SQL = `${PARCEL_SQL}, type_local, surface_reelle_bati, nombre_pieces_principales, no_voie, btq, voie, ${LOT_SQL}`;
const MEASURES: Partial<Record<SortColumn, string>> = {
  surface_reelle_bati: "built", nombre_pieces_principales: "rooms", surface_terrain: "land", price_per_m2: "price_per_m2",
};

/** One line per sale kept by the conditions (`matched`), with its land (`lands`) and its buildings (`buildings`). */
function selection(source: string, conditions: Conditions, simple?: string) {
  return `kept AS (
      SELECT ${SALE_KEY_SQL} AS sale_key, date_mutation, nature_mutation, valeur_fonciere, insee_code, commune, code_postal,
        type_voie, ${PROPERTY_SQL}, ${LAND_SQL}
      FROM ${source} ${where(conditions.sale)}),
    matched AS (
      SELECT sale_key, any_value(date_mutation) AS date_mutation, any_value(insee_code) AS insee_code,
        any_value(nature_mutation) AS nature, any_value(valeur_fonciere) AS sale_price,
        ${simple ? (/\(/.test(simple) ? simple : `any_value(${simple})`) : "NULL"} AS simple
      FROM kept GROUP BY sale_key ${having(conditions.row)}),
    lands AS (
      SELECT sale_key, sum(surface_terrain) AS land
      FROM (SELECT DISTINCT sale_key, ${PARCEL_SQL}, ${LAND_SQL} FROM kept WHERE surface_terrain > 0) GROUP BY sale_key),
    copies AS (
      SELECT sale_key, any_value(valeur_fonciere) AS price, ${PROPERTY_SQL}, count(*) AS copies
      FROM kept WHERE ${BUILDING_SQL} GROUP BY sale_key, ${PROPERTY_SQL}, ${LAND_SQL}),
    properties AS (
      SELECT sale_key, any_value(price) AS price, type_local AS kind, surface_reelle_bati AS surface,
        nombre_pieces_principales AS rooms, max(copies) AS copies
      FROM copies GROUP BY sale_key, ${PROPERTY_SQL}),
    buildings AS (
      SELECT sale_key, nullif(sum(copies * surface), 0) AS built, nullif(sum(copies * rooms), 0) AS rooms,
        CASE WHEN sum(copies) = 1 THEN nullif(any_value(price), 0) / nullif(sum(surface), 0) END AS price_per_m2,
        CASE WHEN sum(copies) = 1 THEN any_value(kind) END AS kind
      FROM properties GROUP BY sale_key)`;
}

/** Keys of one page of sales, or of all of them. Totals follow the same rules as `buildSale`. */
export function pageSql(source: string, conditions: Conditions, sort: Sort, limit?: number, offset = 0) {
  const page = limit === undefined ? "" : `LIMIT ${limit} OFFSET ${offset}`;
  const simple = SIMPLE_SORTS[sort.column];
  if (simple && !conditions.totals.length) {
    return `SELECT ${SALE_KEY_SQL} AS sale_key, insee_code, CAST(date_mutation AS VARCHAR) AS day, count(*) OVER () AS total
      FROM ${source} ${where(conditions.sale)} GROUP BY ${GROUP_SQL} ${having(conditions.row)}
      ORDER BY ${simple} ${sort.direction} NULLS LAST, date_mutation DESC, sale_key ${page}`;
  }
  return `WITH ${selection(source, conditions, simple)}
    SELECT sale_key, insee_code, CAST(date_mutation AS VARCHAR) AS day, count(*) OVER () AS total
    FROM matched LEFT JOIN lands USING (sale_key) LEFT JOIN buildings USING (sale_key) ${where(conditions.totals)}
    ORDER BY ${MEASURES[sort.column] ?? "simple"} ${sort.direction} NULLS LAST, date_mutation DESC, sale_key ${page}`;
}

/** Price per square metre of one property type over the whole selection. */
export type KindFigures = { kind: Kind; used: number; median: number; low: number; high: number };

/**
 * Median and middle half of the price per square metre, per property type, over every sale of the
 * selection. Same rule as the list: only sales with exactly one building have a price per square metre.
 * `marketOnly` leaves out exchanges and expropriations, whose prices are not market prices.
 */
export function figuresSql(source: string, conditions: Conditions, marketOnly: boolean) {
  return `WITH ${selection(source, conditions)}
    SELECT kind, count(*) AS used, median(price_per_m2) AS median,
      quantile_cont(price_per_m2, 0.25) AS low, quantile_cont(price_per_m2, 0.75) AS high
    FROM matched LEFT JOIN lands USING (sale_key) LEFT JOIN buildings USING (sale_key)
    ${where([...conditions.totals, "price_per_m2 IS NOT NULL", ...(marketOnly ? ["nature NOT IN ('Echange', 'Expropriation')"] : [])])}
    GROUP BY kind ORDER BY used DESC, kind`;
}

/** Price per square metre of one property type for one year of the selection. */
export type YearFigures = { kind: Kind; year: number; used: number; median: number };

/** The same sales as `figuresSql`, one line per property type and per year: a median over every year mixes the prices of the first and of the last. */
export function yearlyFiguresSql(source: string, conditions: Conditions, marketOnly: boolean) {
  return `WITH ${selection(source, conditions)}
    SELECT kind, CAST(EXTRACT(YEAR FROM date_mutation) AS INTEGER) AS year, count(*) AS used, median(price_per_m2) AS median
    FROM matched LEFT JOIN lands USING (sale_key) LEFT JOIN buildings USING (sale_key)
    ${where([...conditions.totals, "price_per_m2 IS NOT NULL", ...(marketOnly ? ["nature NOT IN ('Echange', 'Expropriation')"] : [])])}
    GROUP BY kind, year ORDER BY year, used DESC, kind`;
}

export function toYearly(rows: Row[]): YearFigures[] {
  const found = new Map<string, YearFigures>();
  for (const row of rows) {
    const line = { kind: kindOfType(text(row.kind)), year: Number(row.year), used: Number(row.used), median: Number(row.median) };
    // As in `toFigures`: of two types shown as one, the largest group of the year is kept.
    if (!found.has(`${line.kind}:${line.year}`)) found.set(`${line.kind}:${line.year}`, line);
  }
  return [...found.values()];
}

export function toFigures(rows: Row[]): KindFigures[] {
  const byKind = new Map<Kind, KindFigures>();
  for (const row of rows) {
    const kind = kindOfType(text(row.kind));
    // Shops, offices and workshops are one type on the page: only the largest group is kept.
    if (!byKind.has(kind)) byKind.set(kind, { kind, used: Number(row.used), median: Number(row.median), low: Number(row.low), high: Number(row.high) });
  }
  return [...byKind.values()];
}

/* ---------- Around a point ---------- */

/** The parcel identifier used by the published positions. */
const parcelKeySql = (table = "") => `${table}insee_code || lpad(coalesce(nullif(${table}prefixe_section, ''), '0'), 3, '0')
  || lpad(coalesce(${table}section, ''), 2, '0') || lpad(coalesce(${table}no_plan, ''), 4, '0')`;

/** The same identifier, built from one row. Null when the row names no parcel. */
export function parcelKey(row: Row) {
  const [section, plan] = [text(row.section), text(row.no_plan)];
  if (!section || !plan) return null;
  const padded = (value: string, length: number) => value.padStart(length, "0").slice(0, length);
  return `${text(row.insee_code)}${padded(text(row.prefixe_section) || "0", 3)}${padded(section, 2)}${padded(plan, 4)}`;
}

/**
 * Parcels within `metres` of a point. A parcel has one position, the most recent published, as on the map
 * (`positionsSql`): a sale of any year is found by distance once its parcel is known.
 */
export function nearParcelsSql(geography: string, latitude: number, longitude: number, metres: number) {
  const north = metres / 111_320;
  const east = metres / (111_320 * Math.cos(latitude * Math.PI / 180));
  const around = `latitude BETWEEN ${latitude - north} AND ${latitude + north} AND longitude BETWEEN ${longitude - east} AND ${longitude + east}`;
  // Only the parcels seen around the point have their position worked out, not those of a whole department.
  return `SELECT parcel_key FROM (${positionsSql(geography, `SELECT parcel_key FROM ${geography} WHERE ${around}`)})
    WHERE ${around}
      AND 2 * 6371008.8 * asin(sqrt(pow(sin(radians(latitude - ${latitude}) / 2), 2)
        + cos(radians(${latitude})) * cos(radians(latitude)) * pow(sin(radians(longitude - ${longitude}) / 2), 2))) <= ${metres}`;
}

const quoted = (values: string[]) => values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ");

/**
 * Condition on one row: its parcel is one of these. They are given as a table, which the engine looks up at
 * once: written as a plain list, every row is compared with every key, and a kilometre over every year takes minutes.
 */
export const nearCondition = (parcels: string[]) => parcels.length ? `${parcelKeySql()} IN (SELECT unnest([${quoted(parcels)}]))` : "FALSE";

/**
 * Condition on a sale: its commune holds one of these parcels, whose key starts with the code of the commune, or is
 * one of `communes`. The other communes are not read.
 */
export const nearCommunes = (parcels: string[], communes: string[] = []) => `insee_code IN (${quoted([...new Set([...communes, ...parcels.map((key) => key.slice(0, 5))])])})`;

export type PageKey = { sale_key: string; insee_code: string; day: string; total?: unknown };

/** Source rows of a few known sales. Their communes and dates let DuckDB skip the other files. */
export function pageRowsSql(source: string, geography: string, conditions: Conditions, keys: PageKey[]) {
  const list = (values: string[]) => [...new Set(values)].map((value) => `'${value.replaceAll("'", "''")}'`).join(", ");
  const near = [`insee_code IN (${list(keys.map((key) => key.insee_code))})`,
    `date_mutation IN (${[...new Set(keys.map((key) => key.day))].map((day) => `DATE '${day}'`).join(", ")})`];
  return rowsSql(source, geography, { ...conditions, sale: [...conditions.sale, ...near] },
    `SELECT unnest([${list(keys.map((key) => key.sale_key))}]) AS sale_key`);
}

/**
 * One position per parcel, the most recent published: a parcel does not move from one year to the next,
 * so a sale of any year is placed once its parcel is known. `parcels`: a query naming the only ones wanted.
 */
export const positionsSql = (geography: string, parcels = "") =>
  `SELECT parcel_key, arg_max(latitude, date_mutation) AS latitude, arg_max(longitude, date_mutation) AS longitude
    FROM ${geography} ${parcels ? `WHERE parcel_key IN (${parcels})` : ""} GROUP BY parcel_key`;

/** All source rows of the sales returned by `keys`, a query with a `sale_key` column. With positions, each row also names its parcel (`parcel_key`). */
export function rowsSql(source: string, geography: string, conditions: Conditions, keys: string, withRowKey = true) {
  const kept = `SELECT *, ${SALE_KEY_SQL} AS sale_key FROM ${source} ${where(conditions.sale)}`;
  const sales = `SELECT * FROM (${kept}) WHERE sale_key IN (SELECT sale_key FROM (${keys}))`;
  // Only the positions of the parcels of these sales are worked out: a page must not wait for those of a whole department.
  const joined = geography
    ? `WITH sale AS MATERIALIZED (SELECT *, ${parcelKeySql()} AS parcel_key FROM (${sales}))
       SELECT sale.* EXCLUDE (latitude, longitude), coalesce(geo.latitude, sale.latitude) AS latitude, coalesce(geo.longitude, sale.longitude) AS longitude
       FROM sale LEFT JOIN (${positionsSql(geography, "SELECT parcel_key FROM sale")}) AS geo USING (parcel_key)`
    : sales;
  // The export skips the row key: hashing and sorting every row is slow and it is not written.
  return withRowKey ? `SELECT *, ${SOURCE_ROW_KEY_SQL} AS source_row_key, ${MUTATION_KEY_SQL} AS mutation_key FROM (${joined}) ORDER BY sale_key, source_row_key`
    : `${joined} ORDER BY sale_key`;
}

/**
 * Sale targeted by a shared link. `older`: links shared before sales were grouped name one published row;
 * every row is then compared, which is slow, so the key of a sale is looked for alone first.
 */
export const linkedSaleSql = (source: string, conditions: Conditions, wanted: string, older = false) =>
  `SELECT ${SALE_KEY_SQL} AS sale_key, insee_code, CAST(date_mutation AS VARCHAR) AS day FROM ${source} ${where([...conditions.sale,
    `'${wanted.replaceAll("'", "''")}' IN (${SALE_KEY_SQL}${older ? `, ${SOURCE_ROW_KEY_SQL}, ${MUTATION_KEY_SQL}` : ""})`])} ORDER BY sale_key LIMIT 1`;

/* ---------- The history of a parcel and of an address ---------- */

/** Beyond, the history of a place is not read whole: the most recent sales are shown, and the page says how many there are. */
export const HISTORY_SALES = 200;

/**
 * Keys of the sales that have a row meeting `condition`, whatever the search: the most recent first, after those
 * `first` names, with their number before the limit (`total`). `except`: a sale left out, the one already shown.
 */
function relatedSql(source: string, condition: string, first: string, except: string, limit: number) {
  return `SELECT ${SALE_KEY_SQL} AS sale_key, insee_code, CAST(date_mutation AS VARCHAR) AS day, count(*) OVER () AS total
    FROM ${source} WHERE ${condition} GROUP BY ${GROUP_SQL} ${except ? `HAVING ${SALE_KEY_SQL} <> '${except.replaceAll("'", "''")}'` : ""}
    ORDER BY ${first ? `${first} DESC, ` : ""}date_mutation DESC, sale_key LIMIT ${limit}`;
}

/**
 * The other sales with a row on one parcel, over every file given. Those that share a lot number of the open sale
 * (`lots`, on that parcel) come first: beyond the limit, the same flat sold earlier is still found.
 */
export function parcelSalesSql(source: string, parcel: string, lots: string[] = [], except = "", limit = HISTORY_SALES) {
  const shared = lots.length ? `bool_or(${LOTS.map((index) => `lot_${index} IN (${quoted(lots)})`).join(" OR ")})` : "";
  // The key of a parcel starts with the code of its commune: the other communes are not read.
  return relatedSql(source, `insee_code = ${quoted([parcel.slice(0, 5)])} AND ${parcelKeySql()} = ${quoted([parcel])}`, shared, except, limit);
}

/** The sales with a row at one address: `condition` comes from `atAddressCondition`. */
export const addressSalesSql = (source: string, condition: string, limit = HISTORY_SALES) => relatedSql(source, condition, "", "", limit);

/* ---------- Pins of the map ---------- */

/** One pin per parcel: the number of sales placed on it and the most recent one, which the pin opens. */
export type Pin = { parcel: string; latitude: number; longitude: number; sales: number; kind: Kind; price: number | null; day: string; sale: PageKey };
/** Beyond, grouping the pins on the map freezes the page for several seconds. */
export const MAP_PINS = 30_000;

/** The rule of `saleKind`, on one line of `kinds` below. */
const KIND_SQL = `CASE WHEN types > 1 THEN 'other' WHEN types = 1 THEN CASE type WHEN 'Appartement' THEN 'flat' WHEN 'Maison' THEN 'house' ELSE 'premises' END
  WHEN land AND NOT units THEN 'land' ELSE 'other' END`;

/**
 * One line per parcel that holds a sale of the selection, the same sales as `pageSql`. A sale is counted on one
 * parcel, the one `buildSale` gives it. `parcels` and `located` count the parcels and the sales placed, before the limit.
 */
export function pinsSql(source: string, geography: string, conditions: Conditions, limit = MAP_PINS) {
  return `WITH ${selection(source, conditions)},
    chosen AS (
      SELECT sale_key, date_mutation, insee_code, sale_price
      FROM matched LEFT JOIN lands USING (sale_key) LEFT JOIN buildings USING (sale_key) ${where(conditions.totals)}),
    positions AS (${positionsSql(geography)}),
    parts AS (SELECT sale_key, ${parcelKeySql()} AS parcel_key, bool_or(${BUILDING_SQL}) AS built FROM kept GROUP BY ALL),
    placed AS (
      SELECT sale_key, arg_min(parcel_key, (NOT built, parcel_key)) AS parcel_key
      FROM parts JOIN positions USING (parcel_key) GROUP BY sale_key),
    kinds AS (
      SELECT sale_key, count(DISTINCT type_local) FILTER (WHERE ${BUILDING_SQL}) AS types, any_value(type_local) FILTER (WHERE ${BUILDING_SQL}) AS type,
        bool_or(coalesce(type_local, '') <> '') AS units, bool_or(coalesce(nature_culture, '') <> '') AS land
      FROM kept GROUP BY sale_key),
    pins AS (
      SELECT parcel_key, count(*) AS sales, arg_max(sale_key, (date_mutation, sale_key)) AS sale_key,
        CASE WHEN count(DISTINCT ${KIND_SQL}) = 1 THEN any_value(${KIND_SQL}) ELSE 'other' END AS kind
      FROM placed JOIN chosen USING (sale_key) JOIN kinds USING (sale_key) GROUP BY parcel_key)
    SELECT parcel_key, latitude, longitude, sales, kind, sale_key, insee_code, CAST(date_mutation AS VARCHAR) AS day, sale_price AS price,
      count(*) OVER () AS parcels, CAST(sum(sales) OVER () AS BIGINT) AS located
    FROM pins JOIN positions USING (parcel_key) JOIN chosen USING (sale_key)
    ORDER BY date_mutation DESC, parcel_key LIMIT ${limit}`;
}

export function toPins(rows: Row[]): { pins: Pin[]; parcels: number; located: number } {
  return {
    pins: rows.map((row) => ({
      parcel: text(row.parcel_key), latitude: Number(row.latitude), longitude: Number(row.longitude), sales: Number(row.sales), kind: text(row.kind) as Kind,
      price: decimal(row.price), day: text(row.day), sale: { sale_key: text(row.sale_key), insee_code: text(row.insee_code), day: text(row.day) },
    })),
    parcels: Number(rows[0]?.parcels ?? 0),
    located: Number(rows[0]?.located ?? 0),
  };
}

/** The pin of one sale of the page, when it has a position. */
export function pinOfSale(sale: Sale): Pin | null {
  if (sale.latitude === null || sale.longitude === null || !sale.parcelKey) return null;
  return { parcel: sale.parcelKey, latitude: sale.latitude, longitude: sale.longitude, sales: 1, kind: saleKind(sale), price: sale.price, day: sale.date,
    sale: { sale_key: sale.key, insee_code: sale.insee, day: sale.date } };
}

/** The pins of the sales of a page, one per parcel as `pinsSql` makes them: drawn while those of the whole selection are read. */
export function pagePins(sales: Sale[]): Pin[] {
  const byParcel = new Map<string, Pin>();
  for (const sale of sales) {
    const pin = pinOfSale(sale);
    if (!pin) continue;
    const known = byParcel.get(pin.parcel);
    const latest = !known || (compare(pin.day, known.day) || compare(pin.sale.sale_key, known.sale.sale_key)) > 0 ? pin : known;
    byParcel.set(pin.parcel, known ? { ...latest, sales: known.sales + 1, kind: known.kind === pin.kind ? pin.kind : "other" } : pin);
  }
  return [...byParcel.values()];
}

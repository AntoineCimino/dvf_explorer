/** Columns offered in the sale list. Each published DVF field appears exactly once. */
import { SALE_FIELD_LABELS, landUse, natureLabel, postcode, type Sale, type SortColumn } from "./sales.ts";

const decimals = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const integers = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const NONE = "—";

export const area = (value: number | null) => value === null ? NONE : `${decimals.format(value)} m²`;
export const money = (value: number | null) => value === null ? NONE : euros.format(value);
export const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split("-").reverse().join("/") : value || NONE;

const AREAS = new Set<string>(["surface_reelle_bati", "surface_terrain", "carrez_1", "carrez_2", "carrez_3", "carrez_4", "carrez_5"]);

/** One published field as text, or null when it is empty. */
export function fieldText(key: string, value: unknown): string | null {
  if (value == null || !String(value).trim()) return null;
  if (key === "date_mutation") return day(String(value));
  if (key === "valeur_fonciere") return money(Number(value));
  if (key === "nature_mutation") return natureLabel(String(value));
  if (key === "code_postal") return postcode(value);
  if (key === "nature_culture") return `${landUse(value)} (${String(value).trim()})`;
  if (AREAS.has(key)) {
    const parsed = Number(String(value).replace(",", "."));
    return Number.isFinite(parsed) ? area(parsed) : String(value);
  }
  return String(value).trim();
}

export type Column = {
  id: string;
  label: string;
  group: string;
  value: (sale: Sale) => string;
  sort?: SortColumn;
  numeric?: boolean;
};

/** Different values of a field within a sale. */
function values(key: string) {
  return (sale: Sale) => {
    const found = [...new Set(sale.rows.flatMap((row) => fieldText(key, row[key]) ?? []))];
    return found.length ? found.slice(0, 4).join(", ") + (found.length > 4 ? `… (${found.length})` : "") : NONE;
  };
}

const MAIN: Column[] = [
  { id: "date_mutation", label: "Date", group: "Vente", sort: "date_mutation", value: (sale) => day(sale.date) },
  { id: "address", label: "Adresse", group: "Adresse", sort: "address",
    value: (sale) => sale.addresses.length > 1 ? `${sale.addresses[0]} (+${sale.addresses.length - 1})` : sale.addresses[0] ?? "Non renseignée" },
  { id: "type_local", label: "Bien", group: "Bien", sort: "type_local", value: (sale) => sale.label },
  { id: "nombre_pieces_principales", label: "Pièces", group: "Bien", sort: "nombre_pieces_principales", numeric: true,
    value: (sale) => sale.rooms === null ? NONE : integers.format(sale.rooms) },
  { id: "surface_reelle_bati", label: "Surface bâtie", group: "Bien", sort: "surface_reelle_bati", numeric: true, value: (sale) => area(sale.surface) },
  { id: "carrez", label: "Surface Carrez", group: "Lots et Carrez", numeric: true, value: (sale) => area(sale.carrez) },
  { id: "surface_terrain", label: "Terrain", group: "Terrain", sort: "surface_terrain", numeric: true, value: (sale) => area(sale.land) },
  { id: "valeur_fonciere", label: "Prix", group: "Vente", sort: "valeur_fonciere", numeric: true, value: (sale) => money(sale.price) },
  { id: "price_per_m2", label: "€/m²", group: "Vente", sort: "price_per_m2", numeric: true, value: (sale) => money(sale.pricePerM2) },
  { id: "nature_mutation", label: "Nature", group: "Vente", sort: "nature_mutation", value: (sale) => natureLabel(sale.nature) || NONE },
  { id: "commune", label: "Commune", group: "Adresse", sort: "commune", value: (sale) => sale.commune || NONE },
];

function groupOf(key: string) {
  if (/^(lot_|carrez_|nombre_lots|no_volume)/.test(key)) return "Lots et Carrez";
  if (/^(prefixe_section|section|no_plan)$/.test(key)) return "Cadastre";
  if (/nature_culture/.test(key)) return "Terrain";
  if (key === "no_disposition") return "Vente";
  return key === "code_type_local" ? "Bien" : "Adresse";
}

export const COLUMNS: Column[] = [
  ...MAIN,
  ...SALE_FIELD_LABELS.filter(([key]) => !MAIN.some((column) => column.id === key))
    .map(([key, label]): Column => ({ id: key, label, group: groupOf(key), value: values(key) })),
  { id: "latitude", label: "Latitude de la parcelle", group: "Cadastre", value: (sale) => sale.latitude === null ? NONE : String(sale.latitude) },
  { id: "longitude", label: "Longitude de la parcelle", group: "Cadastre", value: (sale) => sale.longitude === null ? NONE : String(sale.longitude) },
];
export const GROUPS = ["Vente", "Adresse", "Bien", "Lots et Carrez", "Terrain", "Cadastre"];

const DEFAULTS = ["date_mutation", "address", "type_local", "nombre_pieces_principales", "surface_reelle_bati", "carrez", "valeur_fonciere", "price_per_m2"];

/** Land is shown by default when the search is about houses or land. */
export function defaultColumns(filters: { localType: string; minLand: string; maxLand: string }) {
  const land = filters.localType === "Maison" || filters.minLand || filters.maxLand;
  return land ? DEFAULTS.flatMap((id) => id === "carrez" ? ["surface_terrain"] : [id]) : DEFAULTS;
}

/** Known columns only, in display order. Null when nothing usable was given. */
export function parseColumns(value: string | null): string[] | null {
  const wanted = new Set((value ?? "").split(","));
  const known = COLUMNS.filter((column) => wanted.has(column.id)).map((column) => column.id);
  return known.length ? known : null;
}

const STORAGE = "dvf-columns";
export function storedColumns() {
  try { return parseColumns(window.localStorage.getItem(STORAGE)); } catch { return null; }
}
export function storeColumns(columns: string[] | null) {
  try {
    if (columns) window.localStorage.setItem(STORAGE, columns.join(","));
    else window.localStorage.removeItem(STORAGE);
  } catch { /* Private browsing: the choice still lives in the page address. */ }
}

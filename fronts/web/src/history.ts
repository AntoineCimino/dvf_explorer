/**
 * The history of a place: the parcel a sale is listed under, the same property sold again, and how its price
 * changed. No browser code here: see tests/history.test.ts.
 *
 * DVF has no identifier of a property. A flat is recognised by its parcels and its lot numbers; a house, sold
 * without lots, by its parcels, its type and its surface. Anything else is not recognised and gets no change.
 */
import { elapsed, money, priceChange, type Elapsed } from "./format.ts";
import { lotsOf, natureLabel, parcelKey, parcelName, type Sale } from "./sales.ts";

const isBuilding = (type: unknown) => !["", "Dépendance"].includes(String(type ?? "").trim());
const oldestFirst = (left: Sale, right: Sale) => left.date < right.date ? -1 : left.date > right.date ? 1 : left.key < right.key ? -1 : 1;
/** DVF publishes five lot numbers per row, and how many there are. */
const PUBLISHED_LOTS = 5;
const beyondPublished = (sale: Sale) => sale.rows.some((row) => Number(row.nombre_lots) > PUBLISHED_LOTS);

/**
 * The parcel whose other sales are listed with a sale: one that holds a building first, then the smallest key.
 * The rule of the pin of the sale, without needing a position. Null when no row names a parcel.
 */
export function mainParcel(sale: Sale): string | null {
  const built = new Map<string, boolean>();
  for (const row of sale.rows) {
    const key = parcelKey(row);
    if (key) built.set(key, Boolean(built.get(key)) || isBuilding(row.type_local));
  }
  // Sorted character by character, as the query engine sorts the keys.
  const keys = [...built.keys()].sort();
  return keys.find((key) => built.get(key)) ?? keys[0] ?? null;
}

/** "EC 58": that parcel as the table of properties writes it. */
export function mainParcelName(sale: Sale) {
  const key = mainParcel(sale);
  const row = key ? sale.rows.find((item) => parcelKey(item) === key) : undefined;
  return row ? parcelName(row) : "";
}

/** The lot numbers of a sale on one parcel: a number means something inside one building only. */
export const lotsOn = (sale: Sale, parcel: string) => [...new Set(sale.rows.flatMap((row) => parcelKey(row) === parcel ? lotsOf(row) : []))];

/**
 * What tells one property from another, or null when DVF does not say enough. With lots on every row: the lots,
 * each with its parcel. Without any lot: one building with a surface, its parcels, its type and that surface.
 */
export function propertyId(sale: Sale): string | null {
  const keys = sale.rows.map(parcelKey);
  if (!keys.length || keys.some((key) => key === null)) return null;
  const lots = sale.rows.map(lotsOf);
  if (lots.every((list) => list.length > 0)) {
    return `L${[...new Set(lots.flatMap((list, index) => [
      ...list.map((lot) => `${keys[index]}:${lot}`),
      // The lots beyond the fifth are not published: their number has to be the same too.
      ...(Number(sale.rows[index].nombre_lots) > PUBLISHED_LOTS ? [`${keys[index]}:/${Number(sale.rows[index].nombre_lots)}`] : []),
    ]))].sort().join("|")}`;
  }
  if (lots.some((list) => list.length > 0)) return null; // Lots and something else: the price covers more than the lots.
  const buildings = sale.units.filter((unit) => isBuilding(unit.type));
  if (buildings.reduce((sum, unit) => sum + unit.count, 0) !== 1 || !buildings[0].surface) return null;
  return `B${[...new Set(keys)].sort().join("|")}|${buildings[0].type}|${buildings[0].surface}`;
}

/** A price that can be compared with another: published and above zero. However low, and whatever the nature: these are real sales. */
export const comparable = (sale: Sale) => sale.price !== null && sale.price > 0;

/** The price of a sale against the sale of the same property before it. */
export type PriceChange = Elapsed & { from: Sale; ratio: number; sameDay: boolean; several: boolean }; // `several`: other prices were published the day it starts from.

/**
 * For each sale, by its key, the change since the nearest earlier sale of the same property with a price.
 * DVF does not say which of two sales of one day came first: they are taken from the lowest price up, and the gap
 * between them is given without a direction.
 */
export function priceChanges(sales: Sale[]): Map<string, PriceChange> {
  const groups = new Map<string, Map<string, Sale>>();
  for (const sale of sales) {
    const id = propertyId(sale);
    if (id) groups.set(id, (groups.get(id) ?? new Map<string, Sale>()).set(sale.key, sale));
  }
  const changes = new Map<string, PriceChange>();
  for (const group of groups.values()) {
    const ordered = [...group.values()].filter(comparable).sort((left, right) => left.date === right.date ? left.price! - right.price! || oldestFirst(left, right) : oldestFirst(left, right));
    ordered.slice(1).forEach((sale, index) => {
      const from = ordered[index];
      const sameDay = from.date === sale.date;
      const several = !sameDay && ordered.some((other) => other.date === from.date && other.price !== from.price);
      changes.set(sale.key, { from, ratio: sale.price! / from.price! - 1, sameDay, several, ...elapsed(from.date, sale.date) });
    });
  }
  return changes;
}

/** The change as the page writes it, with the sale it starts from when the visitor could take it for another, or for an ordinary one. */
export function changeText(change: PriceChange) {
  const { from, sameDay, several } = change;
  const nature = from.nature && from.nature !== "Vente" ? natureLabel(from.nature) : "";
  const origin = [several || nature ? money(from.price!) : "", nature].filter(Boolean).join(", ");
  return `${priceChange(change)}${origin && !sameDay ? ` (depuis ${origin})` : ""}`;
}

/** The sales of the same property as `sale` among `others`, itself included, the oldest first. Only itself when it was sold once, or is not recognised. */
export function sameProperty(sale: Sale, others: Sale[]): Sale[] {
  const id = propertyId(sale);
  const same = id ? others.filter((other) => other.key !== sale.key && propertyId(other) === id) : [];
  return [sale, ...same].sort(oldestFirst);
}

/** How the page says what makes these sales the same property. */
export function propertyBasis(sale: Sale) {
  if (!propertyId(sale)?.startsWith("L")) return "Mêmes parcelles, même type de bien et même surface.";
  return beyondPublished(sale)
    ? "Mêmes parcelles, même nombre de lots et mêmes cinq premiers lots : DVF ne publie pas les suivants."
    : "Mêmes lots sur les mêmes parcelles.";
}

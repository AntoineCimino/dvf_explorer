/**
 * The history of a place: the parcel a sale is listed under, the same property sold again, and how its price
 * changed. No browser code here: see tests/history.test.ts.
 *
 * DVF has no identifier of a property. A flat is recognised by its parcels and its lot numbers; a house, sold
 * without lots, by its parcels, its type and its surface. Anything else is not recognised and gets no change.
 */
import { elapsed, type Elapsed } from "./format.ts";
import { lotsOf, parcelKey, parcelName, type Sale } from "./sales.ts";

const isBuilding = (type: unknown) => !["", "Dépendance"].includes(String(type ?? "").trim());
const OFF_PLAN = "Vente en l'état futur";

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
  // Beyond five lots the others are not published: two sales of different lots would read the same.
  if (sale.rows.some((row) => Number(row.nombre_lots) > 5)) return null;
  const keys = sale.rows.map(parcelKey);
  if (!keys.length || keys.some((key) => key === null)) return null;
  const lots = sale.rows.map(lotsOf);
  if (lots.every((list) => list.length > 0)) {
    return `L${[...new Set(lots.flatMap((list, index) => list.map((lot) => `${keys[index]}:${lot}`)))].sort().join("|")}`;
  }
  if (lots.some((list) => list.length > 0)) return null; // Lots and something else: the price covers more than the lots.
  const buildings = sale.units.filter((unit) => isBuilding(unit.type));
  if (buildings.reduce((sum, unit) => sum + unit.count, 0) !== 1 || !buildings[0].surface) return null;
  return `B${[...new Set(keys)].sort().join("|")}|${buildings[0].type}|${buildings[0].surface}`;
}

/** A price that can be compared with another: published, and a market price. However low: these are real sales. */
export const comparable = (sale: Sale) => sale.price !== null && sale.price > 0 && sale.nature !== "Echange" && sale.nature !== "Expropriation";
const offPlan = (sale: Sale) => sale.nature.startsWith(OFF_PLAN);

/** The price of a sale against the sale of the same property before it. */
export type PriceChange = Elapsed & { from: Sale; ratio: number };

/**
 * For each sale, by its key, the change since the nearest earlier sale of the same property with a comparable
 * price. None between two sales of the same day, none for a sale off plan (what was sold before was not that
 * flat), and none where lots were sold off plan twice: their numbers were given again.
 */
export function priceChanges(sales: Sale[]): Map<string, PriceChange> {
  const groups = new Map<string, Map<string, Sale>>();
  for (const sale of sales) {
    const id = propertyId(sale);
    if (id) groups.set(id, (groups.get(id) ?? new Map<string, Sale>()).set(sale.key, sale));
  }
  const changes = new Map<string, PriceChange>();
  for (const group of groups.values()) {
    const ordered = [...group.values()].sort((left, right) => left.date < right.date ? -1 : left.date > right.date ? 1 : left.key < right.key ? -1 : 1);
    if (ordered.filter(offPlan).length > 1) continue;
    ordered.forEach((sale, index) => {
      if (!comparable(sale) || offPlan(sale)) return;
      const from = ordered.slice(0, index).reverse().find(comparable);
      if (!from || from.date === sale.date) return;
      changes.set(sale.key, { from, ratio: sale.price! / from.price! - 1, ...elapsed(from.date, sale.date) });
    });
  }
  return changes;
}

/** The sales of the same property as `sale` among `others`, itself included, the oldest first. Only itself when it was sold once, or is not recognised. */
export function sameProperty(sale: Sale, others: Sale[]): Sale[] {
  const id = propertyId(sale);
  const same = id ? others.filter((other) => other.key !== sale.key && propertyId(other) === id) : [];
  return [sale, ...same].sort((left, right) => left.date < right.date ? -1 : left.date > right.date ? 1 : left.key < right.key ? -1 : 1);
}

/** How the page says what makes these sales the same property. */
export const propertyBasis = (sale: Sale) => propertyId(sale)?.startsWith("L") ? "Mêmes lots sur les mêmes parcelles." : "Mêmes parcelles, même type de bien et même surface.";

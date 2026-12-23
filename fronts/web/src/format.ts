/** How figures are written on the page, in one place. French rules, digits of equal width. */

// The typeface has no narrow no-break space: a plain no-break space keeps every digit group aligned.
const spaced = (text: string) => text.replace(/\u202f/g, "\u00a0");
const integers = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const decimals = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const shares = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 });

export const NONE = "—";

const known = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export const count = (value: unknown) => known(value) ? spaced(integers.format(value)) : NONE;
export const money = (value: unknown) => known(value) ? spaced(euros.format(value)) : NONE;
export const area = (value: number | null) => value === null ? NONE : `${spaced(decimals.format(value))} m²`;
export const share = (value: number) => spaced(shares.format(value));
export const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split("-").reverse().join("/") : value || NONE;

/** "3 ventes", "1 vente". */
export const plural = (value: number, one: string, many = `${one}s`) => `${count(value)}\u00a0${value > 1 ? many : one}`;

/** Price on a map pin: "285 k€", "1,2 M€". */
export function shortPrice(value: number) {
  if (value >= 1_000_000) return `${spaced(new Intl.NumberFormat("fr-FR", { maximumFractionDigits: value >= 10_000_000 ? 0 : 1 }).format(value / 1_000_000))}\u00a0M€`;
  if (value >= 10_000) return `${Math.round(value / 1000)}\u00a0k€`;
  return money(value);
}

/** Distances are those of parcels, not of front doors: rounded to 10 m. */
export function distance(metres: number) {
  const rounded = Math.round(metres / 10) * 10;
  return rounded >= 1000 ? `${spaced(new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(rounded / 1000))}\u00a0km` : `${rounded}\u00a0m`;
}

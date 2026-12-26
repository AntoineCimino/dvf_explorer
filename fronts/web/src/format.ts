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

/* ---------- Time between two sales ---------- */

export type Elapsed = { years: number; months: number; days: number };

const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Whole years, months and days from one day to a later one ("YYYY-MM-DD"), by the calendar. A month after the 31st
 * is the last day of the next month: from 31 January to 29 February is one month, to 28 February 28 days.
 */
export function elapsed(from: string, to: string): Elapsed {
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  // The day reached a number of months after the start.
  const reached = (months: number) => {
    const index = fromYear * 12 + fromMonth - 1 + months;
    const [year, month] = [Math.floor(index / 12), index % 12 + 1];
    return { year, month, day: Math.min(fromDay, lastDayOf(year, month)) };
  };
  let months = (toYear - fromYear) * 12 + toMonth - fromMonth;
  if (reached(months).day > toDay) months -= 1;
  if (![months, toDay].every(Number.isFinite) || months < 0) return { years: 0, months: 0, days: 0 };
  const start = reached(months);
  const days = Math.round((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(start.year, start.month - 1, start.day)) / 86_400_000);
  return { years: Math.floor(months / 12), months: months % 12, days };
}

/** "5 ans et 4 mois", "1 an", "8 mois"; under a month, "12 jours". */
export function duration({ years, months, days }: Elapsed) {
  const parts = [years ? plural(years, "an") : "", months ? plural(months, "mois", "mois") : ""].filter(Boolean);
  return parts.length ? parts.join(" et ") : plural(days, "jour");
}

/** "+16 % en 1 an et 11 mois", "−4 % en 8 mois": two prices compared, never a rate per year, which DVF cannot support. */
export function priceChange(change: Elapsed & { ratio: number; sameDay?: boolean }) {
  const percent = Math.round(change.ratio * 100);
  const size = percent === 0 ? "moins de 1\u00a0%" : `${count(Math.abs(percent))}\u00a0%`;
  // Which of the two came first is not published: a gap, not a rise or a fall.
  if (change.sameDay) return change.ratio === 0 ? "même prix le même jour" : `écart de ${size} le même jour`;
  const moved = change.ratio === 0 ? "prix inchangé" : percent === 0 ? `écart de ${size}` : `${percent > 0 ? "+" : "−"}${size}`;
  return `${moved} en ${duration(change)}`;
}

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

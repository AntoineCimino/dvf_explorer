/** Around the list of sales: figures of the whole selection, choice of view, order, waiting and empty states. */
import { useEffect, useRef, type ReactNode } from "react";
import { COLUMNS } from "./columns.ts";
import { NONE, count, money, plural } from "./format.ts";
import { Icon, type IconName } from "./icons.tsx";
import { KIND_ICONS } from "./sale-views.tsx";
import type { Kind, KindFigures, Sort, YearFigures } from "./sales.ts";
import { Select } from "./ui.tsx";
import type { ResultsView } from "./url-state.ts";

const KIND_PLURALS: Record<Kind, string> = { flat: "Appartements", house: "Maisons", premises: "Locaux commerciaux ou industriels", land: "Terrains", other: "Autres biens" };

/** In the table by year, where every column of a year counts. The figures above it give the full name. */
const KIND_SHORT: Record<Kind, string> = { ...KIND_PLURALS, premises: "Locaux", other: "Autres" };

/** Under this number of sales, a median says little: it is not shown. */
const MEDIAN_SALES = 5;

/**
 * The median of each property type year by year: over several years, one median mixes the prices of the first
 * and of the last. Shown when the sales cover two years or more; `yearly` is null while it is computed.
 */
function YearlyMedians({ kinds, yearly, years, period, open }: {
  kinds: Kind[]; // The types of the figures above, in their order.
  yearly: YearFigures[] | null;
  years: number[]; // The published years the search covers.
  period: (year: number) => string;
  open: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // Where the years do not all fit, the most recent ones are in view first.
  const showLatest = () => { if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth; };
  useEffect(showLatest, [yearly]);
  const sold = yearly ? [...new Set(yearly.map((line) => line.year))].sort((left, right) => left - right) : [];
  if (yearly && sold.length < 2) return null;
  // From the first to the last year with a sale: a year without any in between is shown as such.
  const columns = yearly ? [...new Set([...years.filter((year) => year > sold[0] && year < sold[sold.length - 1]), ...sold])].sort((left, right) => left - right) : years;
  const used = (kind: Kind, year: number) => yearly?.find((line) => line.kind === kind && line.year === year);
  const few = yearly !== null && kinds.some((kind) => columns.some((year) => (used(kind, year)?.used ?? 0) < MEDIAN_SALES));
  return (
    <details className="mt-3" open={open} onToggle={showLatest} data-yearly={yearly ? "ready" : "pending"}>
      <summary className="flex w-fit items-center gap-1.5 text-sm font-semibold"><Icon name="chevron-right" size={16} className="[details[open]_&]:rotate-90" />Prix médian au m² par année</summary>
      <div ref={scroller} className="scroll-x mt-1" role={yearly ? undefined : "status"}>
        {!yearly && <span className="sr-only">Calcul des prix médians par année…</span>}
        <table className="data-table data-table-pinned" aria-hidden={yearly ? undefined : true}>
          <thead><tr><th scope="col">Bien</th>{columns.map((year) => <th key={year} scope="col" className="num">{period(year)}</th>)}</tr></thead>
          <tbody>{kinds.map((kind) => <tr key={kind}>
            <th scope="row" className="whitespace-nowrap font-normal"><span className={`kind kind-${kind}`}><Icon name={KIND_ICONS[kind]} size={16} />{KIND_SHORT[kind]}</span></th>
            {columns.map((year) => {
              const line = used(kind, year);
              return <td key={year} className="num whitespace-nowrap">{yearly
                ? <><span className="block font-semibold">{line && line.used >= MEDIAN_SALES ? `${money(line.median)}/m²` : NONE}</span><span className="block text-sm text-ink-2">{plural(line?.used ?? 0, "vente")}</span></>
                // The room of the two lines, so that the list under the table does not move when the figures arrive.
                : <><span className="block"><span className="skeleton inline-block h-3.5 w-16 align-middle" /></span><span className="block text-sm"><span className="skeleton inline-block h-3 w-12 align-middle" /></span></>}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
      {few && <p className="mt-2 text-sm text-ink-2">Pas de prix médian sous cinq ventes.</p>}
    </details>
  );
}

/**
 * Price per square metre of the whole selection, one line per property type: flats and houses are
 * never put in one median. `figures` is null when they could not be computed.
 */
export function SelectionFigures({ figures, pending, marketOnly, onMethod, yearly, years, period, wide }: {
  figures: KindFigures[] | null;
  pending: boolean;
  marketOnly: boolean;
  onMethod: () => void;
  yearly: YearFigures[] | null; // The same figures year by year; null while they are computed.
  years: string[]; // The published years the search covers: year by year when there are several.
  period: (year: number) => string; // "2021 S2": a year as the charts name it.
  wide: boolean; // A wide screen has room for the table: it is open at first.
}) {
  if (pending) {
    return <div className="flex flex-wrap gap-x-12 gap-y-3 py-1" role="status"><span className="sr-only">Calcul des prix au mètre carré…</span>
      {[0, 1].map((item) => <div key={item} aria-hidden="true"><div className="skeleton h-4 w-28" /><div className="skeleton mt-1.5 h-6 w-36" /><div className="skeleton mt-1.5 h-4 w-52" /></div>)}</div>;
  }
  if (!figures) return null;
  const method = <button type="button" className="link" onClick={onMethod}>Méthode et limites</button>;
  if (!figures.length) return <p className="text-sm text-ink-2">Aucune vente d’un seul logement ou local dans cette sélection : pas de prix au m² à calculer. {method}</p>;
  return (
    <section aria-label="Prix au mètre carré de toute la sélection">
      <dl className="scroll-x flex gap-x-10 pb-1 lg:flex-wrap lg:gap-x-12 lg:gap-y-3">
        {figures.map((line) => (
          <div key={line.kind} className="shrink-0">
            <dt className={`kind kind-${line.kind} text-sm text-ink-2`}><Icon name={KIND_ICONS[line.kind]} size={16} />{KIND_PLURALS[line.kind]}</dt>
            <dd className="mt-0.5"><span className="num text-lg font-semibold">{money(line.median)}/m²</span> <span className="text-sm text-ink-2">prix médian</span></dd>
            <dd className="num text-sm text-ink-2">
              {line.used >= 5 ? `la moitié entre ${count(line.low)} et ${money(line.high)}/m², ` : ""}{plural(line.used, "vente")}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-sm text-ink-2">
        Ventes d’un seul logement ou local{marketOnly ? ", hors échanges et expropriations" : ""}.<span className="hidden sm:inline"> Le prix comprend les dépendances et le terrain vendus avec.</span> {method}
      </p>
      {years.length > 1 && <YearlyMedians kinds={figures.map((line) => line.kind)} yearly={yearly} years={years.map(Number)} period={period} open={wide} />}
    </section>
  );
}

const VIEWS: Array<[ResultsView, string, IconName]> = [["split", "Liste et carte", "list"], ["list", "Tableau", "table-2"], ["map", "Carte", "map"]];

/** Three views on a wide screen; a phone shows the list or the map. The values are those of the page address. */
export function ViewSwitch({ view, onChange, wide }: { view: ResultsView; onChange: (view: ResultsView) => void; wide: boolean }) {
  const choices: Array<[ResultsView, string, IconName, boolean]> = wide
    ? VIEWS.map(([value, label, icon]) => [value, label, icon, view === value])
    : [["split", "Liste", "list", view !== "map"], ["map", "Carte", "map", view === "map"]];
  return (
    <div className="segmented" role="group" aria-label="Affichage des ventes">
      {choices.map(([value, label, icon, pressed]) => (
        <button key={value} type="button" aria-pressed={pressed} onClick={() => { if (!pressed) onChange(value); }}><Icon name={icon} size={16} />{label}</button>
      ))}
    </div>
  );
}

const ORDERS: Array<[Sort["column"], Sort["direction"], string]> = [
  ["date_mutation", "DESC", "Les plus récentes"], ["date_mutation", "ASC", "Les plus anciennes"],
  ["valeur_fonciere", "ASC", "Prix croissant"], ["valeur_fonciere", "DESC", "Prix décroissant"],
  ["price_per_m2", "ASC", "Prix au m² croissant"], ["price_per_m2", "DESC", "Prix au m² décroissant"],
  ["surface_reelle_bati", "ASC", "Surface croissante"], ["surface_reelle_bati", "DESC", "Surface décroissante"],
];

/** Order of the list. The table has more orders, set from its headers: such an order is shown as it is. */
export function SortSelect({ sort, onSort, disabled, className = "" }: { sort: Sort; onSort: (sort: Sort) => void; disabled: boolean; className?: string }) {
  const value = `${sort.column}:${sort.direction}`;
  const known = ORDERS.some(([column, direction]) => `${column}:${direction}` === value);
  return (
    <label className={`flex items-center gap-2 text-ink-2 ${className}`}>Tri
      <Select className="min-w-0 flex-1 lg:w-52 lg:flex-none" value={value} disabled={disabled} onChange={(event) => {
        const [column, direction] = event.target.value.split(":") as [Sort["column"], Sort["direction"]];
        onSort({ column, direction });
      }}>
        {!known && <option value={value}>{COLUMNS.find((column) => column.sort === sort.column)?.label ?? "Autre"}, ordre {sort.direction === "ASC" ? "croissant" : "décroissant"}</option>}
        {ORDERS.map(([column, direction, label]) => <option key={label} value={`${column}:${direction}`}>{label}</option>)}
      </Select>
    </label>
  );
}

/** Placeholder rows while the first page of a search is read. */
export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" className="border-t border-line">
      <span className="sr-only">Recherche des ventes…</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="border-b border-line px-4 py-3.5">
          <div className="flex justify-between gap-4"><div className="skeleton h-5 w-28" /><div className="skeleton h-4 w-20" /></div>
          <div className="skeleton mt-2 h-4 w-3/5" /><div className="skeleton mt-2 h-4 w-2/5" />
        </div>
      ))}
    </div>
  );
}

/** A message in place of the list, with what the visitor can do next. */
export function Empty({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-14 text-center">
      <h3 className="text-md">{title}</h3>
      {children && <div className="mt-2 text-ink-2">{children}</div>}
      {actions && <div className="mt-5 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

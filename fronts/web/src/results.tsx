/** Around the list of sales: figures of the whole selection, choice of view, order, waiting and empty states. */
import type { ReactNode } from "react";
import { COLUMNS } from "./columns.ts";
import { count, money, plural } from "./format.ts";
import { Icon, type IconName } from "./icons.tsx";
import { KIND_ICONS } from "./sale-views.tsx";
import type { Kind, KindFigures, Sort } from "./sales.ts";
import { Select } from "./ui.tsx";
import type { ResultsView } from "./url-state.ts";

const KIND_PLURALS: Record<Kind, string> = { flat: "Appartements", house: "Maisons", premises: "Locaux commerciaux ou industriels", land: "Terrains", other: "Autres biens" };

/**
 * Price per square metre of the whole selection, one line per property type: flats and houses are
 * never put in one median. `figures` is null when they could not be computed.
 */
export function SelectionFigures({ figures, pending, marketOnly, onMethod }: {
  figures: KindFigures[] | null;
  pending: boolean;
  marketOnly: boolean;
  onMethod: () => void;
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

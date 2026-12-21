import { Fragment, type ReactNode } from "react";
import { COLUMNS, GROUPS, area, day, fieldText, money } from "./columns.ts";
import { SALE_FIELD_LABELS, natureLabel, type Sale, type Sort } from "./sales.ts";

const BUTTON = "rounded-md border border-emerald-800/20 bg-white px-3 py-2 text-xs font-medium disabled:opacity-40";

export function ColumnPicker({ columns, custom, onChange }: {
  columns: string[];
  custom: boolean;
  onChange: (columns: string[] | null) => void;
}) {
  const toggle = (id: string) => {
    const next = COLUMNS.map((column) => column.id).filter((item) => item === id ? !columns.includes(id) : columns.includes(item));
    if (next.length) onChange(next);
  };
  return (
    <details onKeyDown={(event) => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}>
      <summary className="cursor-pointer list-none rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700">Colonnes ({columns.length}) ▾</summary>
      <div className="absolute right-0 top-full z-20 mt-1 max-h-[70vh] w-[min(100%,680px)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500">Votre choix est conservé sur cet appareil et dans les liens partagés.</p>
          <button type="button" disabled={!custom} onClick={() => onChange(null)} className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-xs font-medium disabled:opacity-40">Colonnes par défaut</button>
        </div>
        <div className="gap-6 sm:columns-2">
          {GROUPS.map((group) => <fieldset key={group} className="mb-4 break-inside-avoid">
            <legend className="mb-1 text-xs font-semibold text-emerald-900">{group}</legend>
            {COLUMNS.filter((column) => column.group === group).map((column) => <label key={column.id} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" checked={columns.includes(column.id)} disabled={columns.length === 1 && columns.includes(column.id)} onChange={() => toggle(column.id)} className="h-4 w-4 accent-emerald-800" />{column.label}
            </label>)}
          </fieldset>)}
        </div>
      </div>
    </details>
  );
}

export function SaleTable({ sales, columns, sort, selected, onSort, onToggle, detail, empty }: {
  empty: string;
  sales: Sale[];
  columns: string[];
  sort: Sort;
  selected: string | null;
  onSort: (sort: Sort) => void;
  onToggle: (sale: Sale) => void;
  detail: ReactNode;
}) {
  const shown = COLUMNS.filter((column) => columns.includes(column.id));
  return (
    <div className="@container hidden overflow-x-auto rounded-lg border border-slate-200 md:block">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-600"><tr>
          <th className="w-8"><span className="sr-only">Détail</span></th>
          {shown.map(({ id, label, sort: key, numeric }) => {
            const active = key !== undefined && sort.column === key;
            return <th key={id} scope="col" aria-sort={active ? (sort.direction === "ASC" ? "ascending" : "descending") : undefined}
              className={`whitespace-nowrap px-3 py-3 font-medium ${numeric ? "text-right" : ""}`}>
              {key ? <button type="button" onClick={() => onSort({ column: key, direction: active && sort.direction === "ASC" ? "DESC" : "ASC" })}>{label}{active ? (sort.direction === "ASC" ? " ↑" : " ↓") : ""}</button> : label}
            </th>;
          })}
        </tr></thead>
        <tbody>
          {sales.map((sale) => {
            const open = sale.key === selected;
            return <Fragment key={sale.key}>
              <tr data-sale={sale.key} onClick={() => onToggle(sale)} className={`cursor-pointer border-t border-slate-100 ${open ? "bg-emerald-50" : "hover:bg-slate-50"}`}>
                <td className="pl-3"><button type="button" data-toggle={sale.key} aria-expanded={open} aria-label={`Détail de la vente, ${sale.addresses[0] ?? sale.commune}`}
                  onClick={(event) => { event.stopPropagation(); onToggle(sale); }} className="px-1 py-2 text-slate-500">{open ? "▾" : "▸"}</button></td>
                {shown.map(({ id, value, numeric }) => <td key={id}
                  className={`px-3 py-3 ${numeric ? "whitespace-nowrap text-right tabular-nums" : id === "address" ? "min-w-56" : id === "type_local" ? "min-w-44" : ""} ${id === "valeur_fonciere" || id === "address" ? "font-medium" : ""}`}>{value(sale)}</td>)}
              </tr>
              {open && <tr className="bg-emerald-50/60"><td colSpan={shown.length + 1} className="p-0"><div className="sticky left-0 w-[100cqw] p-4">{detail}</div></td></tr>}
            </Fragment>;
          })}
          {!sales.length && <tr><td colSpan={shown.length + 1} className="px-3 py-12 text-center text-slate-500">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const CARD_FIELDS = new Set(["date_mutation", "address", "type_local", "valeur_fonciere", "price_per_m2"]);

export function SaleCards({ sales, columns, selected, onToggle, detail, empty }: {
  empty: string;
  sales: Sale[];
  columns: string[];
  selected: string | null;
  onToggle: (sale: Sale) => void;
  detail: ReactNode;
}) {
  const extra = COLUMNS.filter((column) => columns.includes(column.id) && !CARD_FIELDS.has(column.id));
  return (
    <div className="space-y-2 md:hidden">
      {sales.map((sale) => {
        const open = sale.key === selected;
        const facts = extra.map((column) => [column.label, column.value(sale)]).filter(([, value]) => value !== "—");
        return <div key={sale.key} className={`rounded-lg border ${open ? "border-emerald-700 bg-emerald-50" : "border-slate-200 bg-white"}`}>
          <button type="button" data-toggle={sale.key} aria-expanded={open} onClick={() => onToggle(sale)} className="w-full p-4 text-left">
            <span className="flex items-baseline justify-between gap-4"><span className="font-semibold">{money(sale.price)}{sale.pricePerM2 !== null && <span className="ml-2 text-xs font-normal text-slate-500">{money(sale.pricePerM2)}/m²</span>}</span><span className="shrink-0 text-xs text-slate-500">{day(sale.date)}</span></span>
            <span className="mt-1 block text-sm font-medium">{sale.addresses[0] ?? "Adresse non renseignée"}{sale.addresses.length > 1 ? ` (+${sale.addresses.length - 1})` : ""}</span>
            <span className="mt-1 block text-sm text-slate-600">{sale.label}</span>
            {facts.length > 0 && <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">{facts.map(([label, value]) => <span key={label}>{label} : {value}</span>)}</span>}
          </button>
          {open && <div className="border-t border-emerald-900/10 p-4">{detail}</div>}
        </div>;
      })}
      {!sales.length && <p className="rounded-lg border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">{empty}</p>}
    </div>
  );
}

export function SaleDetail({ sale, onCopy, onClose, onPrevious, onNext }: {
  sale: Sale;
  onCopy: () => void;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const facts: Array<[string, string]> = [
    ["Prix de la vente", money(sale.price)],
    ["Prix au m² bâti", sale.pricePerM2 === null ? "Non calculable" : `${money(sale.pricePerM2)}/m²`],
    ["Nature", natureLabel(sale.nature) || "—"],
    ["Surface bâtie", area(sale.surface)],
    ["Surface Carrez", area(sale.carrez)],
    ["Terrain", area(sale.land)],
  ];
  return (
    <article aria-label="Détail de la vente">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{sale.addresses[0] ?? "Adresse non renseignée"}</h3>
          <p className="mt-1 text-sm text-slate-600">{sale.label} · vendu le {day(sale.date)}</p>
          {sale.addresses.length > 1 && <p className="mt-1 text-sm text-slate-600">Autres adresses : {sale.addresses.slice(1, 6).join(" ; ")}{sale.addresses.length > 6 ? ` et ${sale.addresses.length - 6} de plus` : ""}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!onPrevious} onClick={onPrevious} className={BUTTON}>Précédente</button>
          <button type="button" disabled={!onNext} onClick={onNext} className={BUTTON}>Suivante</button>
          <button type="button" onClick={onCopy} className={BUTTON}>Copier le lien</button>
          <button type="button" onClick={onClose} className={BUTTON}>Fermer</button>
        </div>
      </div>
      <dl className="mt-4 grid gap-x-5 gap-y-3 text-sm sm:grid-cols-3 xl:grid-cols-6">
        {facts.map(([label, value]) => <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-0.5 font-medium">{value}</dd></div>)}
      </dl>
      {sale.units.length > 0 && <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="pb-1 text-left text-xs font-semibold text-emerald-900">Biens compris dans la vente</caption>
          <thead className="text-xs text-slate-500"><tr>{["Bien", "Pièces", "Surface", "Lots", "Parcelle", "Adresse"].map((label) => <th key={label} scope="col" className="py-1 pr-4 font-medium">{label}</th>)}</tr></thead>
          <tbody>{sale.units.slice(0, 30).map((unit, index) => <tr key={index} className="border-t border-emerald-900/10">
            <td className="py-1.5 pr-4">{unit.count > 1 ? `${unit.count} × ` : ""}{unit.type.replace("industriel. commercial", "industriel, commercial")}</td>
            <td className="py-1.5 pr-4">{unit.rooms ?? "—"}</td><td className="whitespace-nowrap py-1.5 pr-4">{area(unit.surface)}</td>
            <td className="py-1.5 pr-4">{unit.lots.join(", ") || "—"}</td><td className="whitespace-nowrap py-1.5 pr-4">{unit.parcel || "—"}</td><td className="py-1.5">{unit.address || "—"}</td>
          </tr>)}</tbody>
        </table>
        {sale.units.length > 30 && <p className="mt-1 text-xs text-slate-500">30 biens affichés sur {sale.units.length}. L’export CSV les contient tous.</p>}
      </div>}
      <details className="mt-4 rounded-md border border-emerald-900/10 bg-white/70 px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium text-emerald-950">Tous les champs publiés ({sale.rows.length} ligne{sale.rows.length > 1 ? "s" : ""})</summary>
        {sale.rows.slice(0, 20).map((row, index) => <dl key={index} className="mt-3 grid gap-x-5 gap-y-3 border-t border-slate-200 pt-3 text-sm sm:grid-cols-3 xl:grid-cols-5">
          {SALE_FIELD_LABELS.map(([key, label]) => {
            const value = fieldText(key, row[key]);
            return value === null ? null : <div key={key}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-0.5 break-words font-medium">{value}</dd></div>;
          })}
          {row.latitude != null && row.longitude != null && <div><dt className="text-xs text-slate-500">Position de la parcelle (Etalab)</dt><dd className="mt-0.5 font-medium">{String(row.latitude)}, {String(row.longitude)}</dd></div>}
        </dl>)}
        {sale.rows.length > 20 && <p className="mt-2 text-xs text-slate-500">20 lignes affichées sur {sale.rows.length}. L’export CSV les contient toutes.</p>}
      </details>
      <p className="mt-3 text-xs text-slate-600">DVF ne numérote pas les ventes : les lignes de même date, nature, prix et commune sont réunies. Dans de rares cas, deux ventes distinctes sont confondues, ou une vente sur plusieurs communes apparaît en plusieurs fois avec son prix total. Le prix au m² n’est calculé que pour un seul logement ou local, dépendances et terrain compris dans le prix.{sale.rows.some((row) => Number(row.nombre_lots) > 5) ? " DVF ne publie que les cinq premiers lots : la surface Carrez peut être incomplète." : ""}</p>
    </article>
  );
}

/** Sales as a list, as a table, and one sale in detail. */
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { COLUMNS, GROUPS, fieldText } from "./columns.ts";
import { NONE, area, count, day, distance, money, plural } from "./format.ts";
import { changeText, mainParcelName, priceChanges, propertyBasis, sameProperty } from "./history.ts";
import { hoverSale } from "./hover.ts";
import { Icon, type IconName } from "./icons.tsx";
import { SALE_FIELD_LABELS, natureLabel, saleKind, type Kind, type Sale, type Sort } from "./sales.ts";
import { ErrorNote, Select } from "./ui.tsx";

export const KIND_ICONS: Record<Kind, IconName> = { flat: "building-2", house: "house", premises: "store", land: "trees", other: "layers-2" };
export const KIND_NAMES: Record<Kind, string> = { flat: "Appartement", house: "Maison", premises: "Local", land: "Terrain", other: "Autre" };

/** What was sold, with the icon and the colour of its type. */
export function KindLabel({ sale, className = "" }: { sale: Sale; className?: string }) {
  const kind = saleKind(sale);
  return <span className={`kind kind-${kind} ${className}`}><Icon name={KIND_ICONS[kind]} size={16} /><span>{sale.label}</span></span>;
}

const firstAddress = (sale: Sale) => sale.addresses[0] ?? "Adresse non publiée";
const hover = (sale: Sale) => ({
  onPointerEnter: () => hoverSale(sale.key, sale.parcelKey), onPointerLeave: () => hoverSale(null),
  onFocus: () => hoverSale(sale.key, sale.parcelKey), onBlur: () => hoverSale(null),
});

export function ColumnPicker({ columns, custom, onChange, compact = false }: {
  columns: string[];
  custom: boolean;
  onChange: (columns: string[] | null) => void;
  compact?: boolean; // Phones: the icon and the number only.
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const toggle = (id: string) => {
    const next = COLUMNS.map((column) => column.id).filter((item) => item === id ? !columns.includes(id) : columns.includes(item));
    if (next.length) onChange(next);
  };
  return (
    <details ref={menu} className="relative" onKeyDown={(event) => { if (event.key === "Escape" && event.currentTarget.open) { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}>
      <summary className="btn"><Icon name="columns-3" /><span className={compact ? "sr-only" : undefined}>Colonnes</span><span className="num font-normal text-ink-2">{columns.length}</span></summary>
      <div className="menu absolute right-0 top-full z-20 mt-1 max-h-[70vh] w-[min(92vw,42rem)] overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-sm text-ink-2">Votre choix est gardé sur cet appareil et dans les liens que vous partagez.</p>
          <button type="button" disabled={!custom} onClick={() => onChange(null)} className="btn">Colonnes d’origine</button>
        </div>
        <div className="gap-6 sm:columns-2">
          {GROUPS.map((group) => <fieldset key={group} className="mb-4 break-inside-avoid">
            <legend className="mb-1 text-sm font-semibold">{group}</legend>
            {COLUMNS.filter((column) => column.group === group).map((column) => <label key={column.id} className="flex items-center gap-2 py-1">
              <input type="checkbox" checked={columns.includes(column.id)} disabled={columns.length === 1 && columns.includes(column.id)} onChange={() => toggle(column.id)} className="size-4 accent-brand" />{column.label}
            </label>)}
          </fieldset>)}
        </div>
      </div>
    </details>
  );
}

/** The full table: every chosen column, sortable. The detail of a sale opens under its row. */
export function SaleTable({ sales, columns, sort, selected, onSort, onToggle, detail }: {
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
    <div className="scroll-x @container">
      <table className="data-table">
        <thead><tr>
          <th className="w-8"><span className="sr-only">Détail</span></th>
          {shown.map(({ id, label, sort: key, numeric }) => {
            const active = key !== undefined && sort.column === key;
            return <th key={id} scope="col" aria-sort={active ? (sort.direction === "ASC" ? "ascending" : "descending") : undefined} className={numeric ? "num" : ""}>
              {key ? <button type="button" className="sort" onClick={() => onSort({ column: key, direction: active && sort.direction === "ASC" ? "DESC" : "ASC" })}>
                {label}<Icon name={active ? (sort.direction === "ASC" ? "arrow-up" : "arrow-down") : "arrow-up-down"} size={14} />
              </button> : label}
            </th>;
          })}
        </tr></thead>
        <tbody>
          {sales.map((sale) => {
            const open = sale.key === selected;
            return <Fragment key={sale.key}>
              <tr data-sale={sale.key} data-parcel={sale.parcelKey} onClick={() => onToggle(sale)} className={`is-row cursor-pointer ${open ? "is-open" : ""}`}
                onPointerEnter={() => hoverSale(sale.key, sale.parcelKey)} onPointerLeave={() => hoverSale(null)}>
                <td className="pr-0"><button type="button" data-toggle={sale.key} aria-expanded={open} aria-label={`Détail de la vente, ${firstAddress(sale)}`}
                  onClick={(event) => { event.stopPropagation(); onToggle(sale); }} className="grid size-6 place-items-center rounded-md text-ink-2"><Icon name={open ? "chevron-down" : "chevron-right"} size={16} /></button></td>
                {shown.map(({ id, value, numeric }) => <td key={id}
                  className={`${numeric ? "num" : id === "address" ? "min-w-56" : id === "type_local" ? "min-w-44" : ""} ${id === "valeur_fonciere" ? "font-semibold" : ""}`}>
                  {id === "type_local" ? <KindLabel sale={sale} /> : value(sale)}</td>)}
              </tr>
              {open && <tr className="is-open"><td colSpan={shown.length + 1} className="p-0"><div className="sticky left-0 w-[100cqw] px-4 pb-5 pt-2">{detail}</div></td></tr>}
            </Fragment>;
          })}
        </tbody>
      </table>
    </div>
  );
}

const LIST_FIELDS = new Set(["date_mutation", "address", "type_local", "valeur_fonciere", "price_per_m2", "nombre_pieces_principales", "surface_reelle_bati", "surface_terrain"]);

/** Two or three lines per sale: fits beside the map, and on a phone. */
export function SaleList({ sales, columns, selected, onToggle, distanceOf }: {
  sales: Sale[];
  columns: string[];
  selected: string | null;
  onToggle: (sale: Sale) => void;
  distanceOf: (sale: Sale) => number | null;
}) {
  // Columns added by the visitor are shown under each sale.
  const extra = COLUMNS.filter((column) => columns.includes(column.id) && !LIST_FIELDS.has(column.id));
  return (
    <ul className="border-t border-line">
      {sales.map((sale) => {
        const open = sale.key === selected;
        const far = distanceOf(sale);
        const facts = [sale.rooms && `${count(sale.rooms)} pièce${sale.rooms > 1 ? "s" : ""}`, sale.surface && area(sale.surface), sale.land && `terrain ${area(sale.land)}`].filter(Boolean);
        const added = extra.map((column) => [column.label, column.value(sale)]).filter(([, value]) => value !== NONE);
        return <li key={sale.key}>
          <button type="button" data-sale={sale.key} data-parcel={sale.parcelKey} data-toggle={sale.key} aria-expanded={open} onClick={() => onToggle(sale)} className={`sale-row ${open ? "is-open" : ""}`} {...hover(sale)}>
            <span className="flex items-baseline justify-between gap-4">
              <span className="num text-md font-semibold">{sale.price === null ? "Prix non publié" : money(sale.price)}</span>
              {sale.pricePerM2 !== null && <span className="num text-ink-2">{money(sale.pricePerM2)}/m²</span>}
            </span>
            <span className="mt-0.5 block">{firstAddress(sale)}{sale.addresses.length > 1 ? ` et ${sale.addresses.length - 1} autre${sale.addresses.length > 2 ? "s" : ""}` : ""}</span>
            <span className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-sm text-ink-2">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2"><KindLabel sale={sale} className="text-ink" />{facts.length > 0 && <span>{facts.join(", ")}</span>}</span>
              {/* Pushed to the right edge, also when a long description sends it to a line of its own. */}
              <span className="num ml-auto">{day(sale.date)}{far !== null ? `, à ${distance(far)}` : ""}</span>
            </span>
            {added.length > 0 && <span className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-ink-2">{added.map(([label, value]) => <span key={label}>{label} : {value}</span>)}</span>}
          </button>
        </li>;
      })}
    </ul>
  );
}

function whyNoPricePerM2(sale: Sale) {
  if (sale.price === null || sale.price === 0) return "prix non publié";
  const buildings = sale.units.filter((unit) => unit.type !== "Dépendance").reduce((sum, unit) => sum + unit.count, 0);
  if (buildings > 1) return "plusieurs biens dans la vente";
  if (buildings === 0) return "pas de logement ni de local";
  return "surface non publiée";
}

/* ---------- The history of a parcel and of an address ---------- */

/**
 * The sales of a parcel or of an address over every year, whatever the search. `unread`: the engine does not
 * hold every year, and nothing is read before the visitor asks. `total`: their number before the limit.
 */
export type SaleHistory = { state: "unread" } | { state: "reading"; files: { done: number; total: number } | null } | { state: "failed" } | { state: "ready"; sales: Sale[]; total: number };

const newestFirst = (left: Sale, right: Sale) => left.date < right.date ? 1 : left.date > right.date ? -1 : left.key < right.key ? -1 : 1;
/** "Lecture… : 7 fichiers sur 19…" while files are read, as the title of the results says it. */
const readingText = (what: string, files: { done: number; total: number } | null) => files ? `${what} : ${plural(files.done, "fichier")} sur ${count(files.total)}…` : `${what}…`;
const moreText = (hidden: number) => hidden > 1 ? `Afficher les ${count(hidden)} autres` : "Afficher l’autre";
const beyondText = (shown: number, total: number) => `Les ${count(shown)} ventes les plus récentes sont affichées, sur ${count(total)}.`;

function HistoryWaiting({ what, files }: { what: string; files: { done: number; total: number } | null }) {
  return (
    <div role="status" className="mt-2">
      {/* Said aloud at once; shown when files travel, which takes seconds. */}
      <span className={files ? "text-sm text-ink-2" : "sr-only"}>{readingText(what, files)}</span>
      <div aria-hidden="true" className="mt-1.5"><div className="skeleton h-4 w-3/5" /><div className="skeleton mt-2 h-4 w-4/5" /><div className="skeleton mt-2 h-4 w-2/5" /></div>
    </div>
  );
}

/** Shows the first rows of a list, and the others on request: the keyboard focus then goes to the first of them (`rows`: their buttons). */
function useFirstRows(limit: number, total: number, resetOn: string, rows: string) {
  const [all, setAll] = useState({ key: resetOn, shown: false });
  const list = useRef<HTMLElement | null>(null);
  const showsAll = all.key === resetOn && all.shown;
  const showAll = () => {
    setAll({ key: resetOn, shown: true });
    window.requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>(rows)[limit]?.focus());
  };
  return { shown: showsAll ? total : Math.min(limit, total), hidden: showsAll ? 0 : Math.max(0, total - limit), showAll, list };
}

/**
 * In the panel of a sale: the other sales of its parcel over every year, whatever the search. The sales of the
 * same property come first, with the change of price from one to the next. `history` is null for the whole
 * country, where the parcel is not read.
 */
export function ParcelSales({ sale, history, since, onOpen, onRetry }: {
  sale: Sale;
  history: SaleHistory | null;
  since: string; // "janvier 2014": first month of the published sales.
  onOpen: (sale: Sale) => void;
  onRetry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const sales = history?.state === "ready" ? history.sales : [];
  const same = sameProperty(sale, sales);
  const others = sales.filter((item) => !same.includes(item)).sort(newestFirst);
  const { shown, hidden, showAll, list } = useFirstRows(5, others.length, sale.key, "[data-parcel-others] button[data-open]");
  const title = useId();
  const parcel = mainParcelName(sale);
  const changes = same.length > 1 ? priceChanges(same) : new Map();
  const natures = same.some((item) => item.nature !== "Vente");
  const elsewhere = others.some((item) => (item.addresses[0] ?? "") !== (sale.addresses[0] ?? ""));
  const open = (item: Sale) => ({ onClick: () => onOpen(item), className: "is-row cursor-pointer", "data-related": item.key });
  const dateOf = (item: Sale) => <button type="button" className="link num" data-open onClick={(event) => { event.stopPropagation(); onOpen(item); }}>{day(item.date)}</button>;
  return (
    <section className="mt-6" aria-labelledby={title} data-parcel-sales={history?.state ?? "country"} ref={list}>
      <h4 id={title} ref={heading} tabIndex={-1} className="text-base font-semibold">Sur la même parcelle</h4>
      {!history ? <p className="mt-1 text-ink-2">Pour voir les autres ventes de cette parcelle, choisissez son département ou sa commune.</p>
        // The button leaves with the message: the focus goes to the heading of what is read again.
        : history.state === "failed" ? <ErrorNote className="mt-2"><p>Les autres ventes de cette parcelle n’ont pas pu être lues.</p><button type="button" className="link mt-1" onClick={() => { onRetry(); heading.current?.focus(); }}>Réessayer</button></ErrorNote>
        : history.state !== "ready" ? <HistoryWaiting what="Lecture des autres ventes de la parcelle" files={history.state === "reading" ? history.files : null} />
        : <>
          <p className="mt-1 text-ink-2" data-parcel-count={history.total}>
            {history.total ? plural(history.total, "autre vente publiée", "autres ventes publiées") : "Aucune autre vente publiée"} sur cette parcelle{parcel ? ` (${parcel})` : ""}{since ? ` depuis ${since}` : ""}.
          </p>
          {same.length > 1 && <>
            <div className="scroll-x mt-4">
              <table className="data-table" data-same-property>
                <caption className="pb-1 text-left text-sm font-semibold">Ce bien, vendu {count(same.length)} fois</caption>
                <thead><tr><th scope="col">Date</th>{natures && <th scope="col">Nature</th>}<th scope="col" className="num">Prix</th><th scope="col">Évolution</th></tr></thead>
                <tbody>{same.map((item) => {
                  const change = changes.get(item.key);
                  const current = item.key === sale.key;
                  return <tr key={item.key} {...(current ? { "aria-current": "true" as const, className: "is-open" } : open(item))}>
                    <td className="whitespace-nowrap">{current ? <><span className="num">{day(item.date)}</span> <span className="text-sm text-ink-2">cette vente</span></> : dateOf(item)}</td>
                    {natures && <td>{natureLabel(item.nature) || NONE}</td>}
                    <td className="num font-semibold">{item.price === null ? "Non publié" : money(item.price)}</td>
                    <td className="whitespace-nowrap">{change ? changeText(change) : NONE}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            <p className="mt-2 text-sm text-ink-2">{propertyBasis(sale)} L’évolution compare deux prix publiés : DVF ne dit ni si des travaux ont été faits, ni si une vente ne portait que sur une part du bien.</p>
          </>}
          {others.length > 0 && <div className="scroll-x mt-4">
            <table className="data-table" data-parcel-others>
              <caption className="pb-1 text-left text-sm font-semibold">{same.length > 1 ? "Les autres ventes de la parcelle" : "Les ventes de la parcelle"}</caption>
              <thead><tr>
                <th scope="col">Date</th><th scope="col">Bien</th><th scope="col" className="num">Surface</th><th scope="col" className="num">Prix</th><th scope="col" className="num">Prix au m²</th>
                {elsewhere && <th scope="col">Adresse</th>}
              </tr></thead>
              <tbody>{others.slice(0, shown).map((item) => <tr key={item.key} {...open(item)}>
                <td className="whitespace-nowrap">{dateOf(item)}</td>
                <td className="min-w-44"><KindLabel sale={item} /></td>
                <td className="num">{area(item.surface)}</td>
                <td className="num font-semibold">{item.price === null ? "Non publié" : money(item.price)}</td>
                <td className="num">{item.pricePerM2 === null ? NONE : `${money(item.pricePerM2)}/m²`}</td>
                {elsewhere && <td className="min-w-48">{firstAddress(item)}</td>}
              </tr>)}</tbody>
            </table>
          </div>}
          {hidden > 0 && <button type="button" className="btn mt-3" onClick={showAll}>{moreText(hidden)}</button>}
          {history.total > sales.length && <p className="mt-2 text-sm text-ink-2">{beyondText(sales.length, history.total)}</p>}
        </>}
    </section>
  );
}

/**
 * Above the sales around a searched address: the sales at that address itself, over every year and whatever the
 * filters. Compact: the list of the search comes right after.
 */
export function AddressSales({ history, since, selected, onOpen, onShow, onRetry, className = "" }: {
  history: SaleHistory;
  since: string; // "janvier 2014": first month of the published sales.
  selected: string | null; // The open sale.
  onOpen: (sale: Sale) => void;
  onShow: () => void; // Reads the years the engine does not hold.
  onRetry: () => void;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The button leaves once it is used: the focus goes to the heading of what is being read.
  const ask = (read: () => void) => () => { read(); heading.current?.focus(); };
  const sales = history.state === "ready" ? history.sales : [];
  const { shown, hidden, showAll, list } = useFirstRows(3, sales.length, sales[0]?.key ?? "", "button[data-open]");
  const title = useId();
  const changes = priceChanges(sales);
  return (
    <section className={`mb-5 ${className}`} aria-labelledby={title} data-address-sales={history.state} ref={list}>
      <h3 id={title} ref={heading} tabIndex={-1} className="text-md">À cette adresse</h3>
      {history.state === "unread" ? <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 text-ink-2">
        <span>Les ventes de cette adresse, toutes années confondues, ne sont pas encore lues.</span><button type="button" className="btn" onClick={ask(onShow)}>Afficher</button>
      </p>
        : history.state === "failed" ? <ErrorNote className="mt-2"><p>Les ventes de cette adresse n’ont pas pu être lues.</p><button type="button" className="link mt-1" onClick={ask(onRetry)}>Réessayer</button></ErrorNote>
        : history.state === "reading" ? <HistoryWaiting what="Lecture des ventes de cette adresse" files={history.files} />
        : <>
          <p className="mt-1 text-ink-2" data-address-count={history.total}>{history.total
            ? `${plural(history.total, "vente publiée", "ventes publiées")}${since ? ` depuis ${since}` : ""}, toutes années confondues et sans tenir compte des filtres.`
            : `Aucune vente trouvée à cette adresse${since ? ` depuis ${since}` : ""}. Les ventes voisines sont dans la liste.`}</p>
          {sales.length > 0 && <ul className="mt-2 border-t border-line">
            {sales.slice(0, shown).map((sale) => {
              const change = changes.get(sale.key);
              return <li key={sale.key}>
                <button type="button" data-related={sale.key} data-open aria-current={sale.key === selected ? "true" : undefined} onClick={() => onOpen(sale)}
                  className={`related-row ${sale.key === selected ? "is-open" : ""}`} {...hover(sale)}>
                  <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2"><span className="num">{day(sale.date)}</span><KindLabel sale={sale} />{sale.surface !== null && <span className="num text-ink-2">{area(sale.surface)}</span>}
                      {/* An exchange or a sale off plan is not a price like the others: said beside it, since a change may start from it. */}
                      {sale.nature && sale.nature !== "Vente" && <span className="text-sm text-ink-2" data-nature>{natureLabel(sale.nature)}</span>}</span>
                    <span className="num ml-auto"><span className="font-semibold">{sale.price === null ? "Prix non publié" : money(sale.price)}</span>{sale.pricePerM2 !== null && <span className="text-ink-2">, {money(sale.pricePerM2)}/m²</span>}</span>
                  </span>
                  {change && <span className="num mt-0.5 block text-right text-sm text-ink-2" data-change>{changeText(change)}</span>}
                </button>
              </li>;
            })}
          </ul>}
          {hidden > 0 && <button type="button" className="btn mt-3" onClick={showAll}>{moreText(hidden)}</button>}
          {history.total > sales.length && <p className="mt-2 text-sm text-ink-2">{beyondText(sales.length, history.total)}</p>}
        </>}
    </section>
  );
}

export function SaleDetail({ sale, far, history, onCopy, onClose, back = false, onPrevious, onNext, onMethod }: {
  sale: Sale;
  far: number | null; // Metres from the searched address.
  history?: ReactNode; // The other sales of its parcel.
  onCopy: () => Promise<void>;
  onClose?: () => void; // None inside a sheet, which has its own close button.
  back?: boolean; // The detail covers the list: closing goes back to it.
  onPrevious?: () => void;
  onNext?: () => void;
  onMethod: () => void;
}) {
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const facts: Array<[string, ReactNode]> = [
    ["Prix de la vente", sale.price === null ? "Non publié" : money(sale.price)],
    ["Prix au m² bâti", sale.pricePerM2 === null ? <>Non calculé <span className="block text-sm font-normal text-ink-2">{whyNoPricePerM2(sale)}</span></> : `${money(sale.pricePerM2)}/m²`],
    ["Surface bâtie", sale.surface === null ? "Non publiée" : area(sale.surface)],
    ["Surface Carrez", sale.carrez === null ? "Non publiée" : area(sale.carrez)],
    ["Terrain", sale.land === null ? "Aucun ou non publié" : area(sale.land)],
    ["Nature", natureLabel(sale.nature) || "Non publiée"],
  ];
  const severalAddresses = sale.addresses.length > 1; // Otherwise the address is the title.
  return (
    <article aria-label="Détail de la vente" data-sale-detail className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h3 className="text-lg" data-sale-title tabIndex={-1}>{firstAddress(sale)}</h3>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-ink-2"><KindLabel sale={sale} className="text-ink" /><span>vendu le {day(sale.date)}{far !== null ? `, à ${distance(far)} de l’adresse cherchée` : ""}</span></p>
          {sale.addresses.length > 1 && <p className="mt-1 text-sm text-ink-2">Autres adresses : {sale.addresses.slice(1, 6).join(" ; ")}{sale.addresses.length > 6 ? ` et ${sale.addresses.length - 6} de plus` : ""}</p>}
        </div>
        <div className="no-print flex flex-wrap items-center gap-1.5">
          {/* Not `disabled`: at either end of the page, the keyboard focus stays on the button. */}
          <button type="button" aria-disabled={!onPrevious} onClick={onPrevious} className="btn btn-icon" aria-label="Vente précédente"><Icon name="chevron-left" /></button>
          <button type="button" aria-disabled={!onNext} onClick={onNext} className="btn btn-icon" aria-label="Vente suivante"><Icon name="chevron-right" /></button>
          <button type="button" onClick={() => { onCopy().then(() => setCopied("yes"), () => setCopied("no")); }} className="btn">
            <Icon name={copied === "yes" ? "check" : "link"} /><span aria-live="polite">{copied === "yes" ? "Lien copié" : copied === "no" ? "Copie impossible" : "Copier le lien"}</span>
          </button>
          {onClose && <button type="button" onClick={onClose} className="btn" data-sale-close><Icon name={back ? "arrow-left" : "x"} />{back ? "Retour à la liste" : "Fermer"}</button>}
        </div>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
        {facts.map(([label, value]) => <div key={label}><dt className="text-sm text-ink-2">{label}</dt><dd className="num mt-0.5 font-semibold">{value}</dd></div>)}
      </dl>
      {sale.units.length > 0 && <div className="scroll-x mt-6">
        <table className="data-table">
          <caption className="pb-1 text-left text-base font-semibold">Biens compris dans la vente</caption>
          <thead><tr>
            <th scope="col">Bien</th><th scope="col" className="num">Nombre</th><th scope="col" className="num">Pièces</th><th scope="col" className="num">Surface</th>
            <th scope="col">Lots</th><th scope="col">Parcelle</th>{severalAddresses && <th scope="col">Adresse</th>}
          </tr></thead>
          <tbody>{sale.units.slice(0, 30).map((unit, index) => <tr key={index}>
            <td>{unit.type.replace("industriel. commercial", "industriel, commercial")}</td>
            <td className="num">{unit.count}</td><td className="num">{unit.rooms ?? NONE}</td><td className="num">{area(unit.surface)}</td>
            <td>{unit.lots.join(", ") || NONE}</td><td className="whitespace-nowrap">{unit.parcel || NONE}</td>{severalAddresses && <td className="min-w-48">{unit.address || NONE}</td>}
          </tr>)}</tbody>
        </table>
        {sale.units.length > 30 && <p className="mt-2 text-sm text-ink-2">30 biens affichés sur {sale.units.length}. Le fichier téléchargé les contient tous.</p>}
      </div>}
      {history}
      <details className="mt-6 border-t border-line pt-3">
        <summary className="flex items-center gap-1.5 font-semibold"><Icon name="chevron-right" size={16} className="[details[open]_&]:rotate-90" />Toutes les informations publiées ({sale.rows.length} ligne{sale.rows.length > 1 ? "s" : ""})</summary>
        {sale.rows.slice(0, 20).map((row, index) => <dl key={index} className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-line pt-3 sm:grid-cols-3">
          {SALE_FIELD_LABELS.map(([key, label]) => {
            const value = fieldText(key, row[key]);
            return value === null ? null : <div key={key}><dt className="text-sm text-ink-2">{label}</dt><dd className="mt-0.5 break-words">{value}</dd></div>;
          })}
          {row.latitude != null && row.longitude != null && <div><dt className="text-sm text-ink-2">Position de la parcelle</dt><dd className="num mt-0.5">{String(row.latitude)}, {String(row.longitude)}</dd></div>}
        </dl>)}
        {sale.rows.length > 20 && <p className="mt-2 text-sm text-ink-2">20 lignes affichées sur {sale.rows.length}. Le fichier téléchargé les contient toutes.</p>}
      </details>
      <p className="mt-5 text-sm text-ink-2">
        DVF ne publie ni l’étage, ni l’état du bien, ni son année de construction, ni son diagnostic énergétique.
        Le prix couvre tout ce qui a été vendu ensemble, dépendances et terrain compris.
        {sale.rows.some((row) => Number(row.nombre_lots) > 5) ? " Seuls les cinq premiers lots sont publiés : la surface Carrez peut être incomplète." : ""}
        {" "}<button type="button" className="link" onClick={onMethod}>Comment les ventes sont reconstituées</button>
      </p>
    </article>
  );
}

/** In place of a sale chosen on the map, while it is read; or what to do when it could not be. */
export function SaleWaiting({ failed, onRetry, onClose, back = false }: {
  failed: boolean;
  onRetry: () => void;
  onClose?: () => void; // None inside a sheet, which has its own close button.
  back?: boolean; // The panel covers the list: closing goes back to it.
}) {
  return (
    <div data-sale-waiting className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        {failed
          ? <ErrorNote className="min-w-0 flex-1"><p>Cette vente n’a pas pu être lue.</p><button type="button" className="link mt-1" onClick={onRetry}>Réessayer</button></ErrorNote>
          : <div role="status" className="min-w-0 flex-1"><span className="sr-only">Lecture de la vente…</span><div aria-hidden="true"><div className="skeleton h-6 w-3/5" /><div className="skeleton mt-2.5 h-4 w-2/5" /></div></div>}
        {onClose && <button type="button" onClick={onClose} className="btn no-print" data-sale-close><Icon name={back ? "arrow-left" : "x"} />{back ? "Retour à la liste" : "Fermer"}</button>}
      </div>
      {!failed && <div aria-hidden="true" className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => <div key={index}><div className="skeleton h-4 w-24" /><div className="skeleton mt-1.5 h-5 w-28" /></div>)}
      </div>}
    </div>
  );
}

export function Pager({ page, pageSize, total, querying, onPage, onPageSize, label = "Pages de ventes", unit = "Ventes par page" }: {
  page: number; pageSize: number; total: number; querying: boolean; onPage: (page: number) => void; onPageSize: (size: number) => void;
  label?: string; unit?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const last = page + 1 >= pages;
  return (
    <nav aria-label={label} className="no-print flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-icon" disabled={querying || page === 0} onClick={() => onPage(0)} aria-label="Première page"><Icon name="chevrons-left" /></button>
        <button type="button" className="btn btn-icon" disabled={querying || page === 0} onClick={() => onPage(page - 1)} aria-label="Page précédente"><Icon name="chevron-left" /></button>
        <span className="num px-2 text-ink-2">Page {count(page + 1)} sur {count(pages)}</span>
        <button type="button" className="btn btn-icon" data-page-next disabled={querying || last} onClick={() => onPage(page + 1)} aria-label="Page suivante"><Icon name="chevron-right" /></button>
        <button type="button" className="btn btn-icon" disabled={querying || last} onClick={() => onPage(pages - 1)} aria-label="Dernière page"><Icon name="chevrons-right" /></button>
      </div>
      <label className="flex items-center gap-2 text-ink-2">{unit}
        <Select className="w-20" value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}>
          <option value={25}>25</option><option value={50}>50</option><option value={100}>100</option>
        </Select>
      </label>
    </nav>
  );
}

/** Indicators: the country in one line, a commune year by year, and the table of communes. */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { NONE, area, count, money } from "./format.ts";
import { Icon } from "./icons.tsx";
import type { Kpi, Place } from "./published.ts";
import { Pager } from "./sale-views.tsx";
import { cityName, postcode } from "./sales.ts";
import { spacedLabels, yearPositions, yearRuns } from "./trend.ts";
import { Note } from "./ui.tsx";

type KpiSort = "commune" | "year" | "transaction_count" | "median_price" | "median_price_per_m2" | "median_surface";

const perM2 = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `${money(value)}/m²` : NONE;
const middleHalf = (row: Kpi) => typeof row.p25_price_per_m2 === "number" && typeof row.p75_price_per_m2 === "number"
  ? `${count(row.p25_price_per_m2)} à ${money(row.p75_price_per_m2)}` : NONE;

function Figure({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div>
      <dt className="text-sm text-ink-2">{label}</dt>
      <dd className="num text-lg font-semibold">{value}</dd>
      {note && <dd className="text-sm text-ink-2">{note}</dd>}
    </div>
  );
}

/** Width of an element, followed as the window changes. 0 until it is measured. */
function useWidth() {
  // The element can appear after the first render (figures still being read): a state, not a ref.
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width] as const;
}

const CHART_HEIGHT = 210;

/**
 * Median price per square metre of a commune, year by year, with the middle half of the sales behind it.
 * Drawn at the real width of the page, so that the text keeps its size on a phone; where the years are
 * too close, only some are labelled, the latest always. The table below gives every figure.
 */
function TrendChart({ rows, period, label }: { rows: Kpi[]; period: (year: number) => string; label: string }) {
  const [frame, measured] = useWidth();
  const median = (row: Kpi) => Number(row.median_price_per_m2 ?? 0);
  const valid = rows.filter((row) => median(row) > 0);
  if (!valid.length) return <p className="mt-4 text-ink-2">Aucun prix médian au m² n’est publié pour cette commune.</p>;
  const width = measured;
  const height = CHART_HEIGHT;
  const side = width < 480 ? 30 : 44; // Room for half a label at both ends.
  const [top, bottom] = [30, 30];
  const banded = valid.length > 1 && valid.length === rows.length && rows.every((row) => Number(row.p25_price_per_m2) > 0 && Number(row.p75_price_per_m2) > 0);
  const values = valid.flatMap((row) => banded ? [Number(row.p25_price_per_m2), median(row), Number(row.p75_price_per_m2)] : [median(row)]);
  const lowest = Math.min(...values);
  const span = Math.max(...values) - lowest || lowest || 1;
  const years = rows.map((row) => row.year);
  const places = yearPositions(years, side, width - side);
  const x = (index: number) => places[index];
  const y = (value: number) => top + (1 - (value - lowest) / span) * (height - top - bottom);
  const dated = spacedLabels(places, 52);
  // Figures are spaced among the years that have one: a latest year without a median takes no room from its neighbour.
  const withValue = years.map((_, index) => index).filter((index) => median(rows[index]) > 0);
  const keptValues = spacedLabels(withValue.map((index) => places[index]), 60);
  const valued = new Set(withValue.filter((_, order) => keptValues.has(order)));
  // Neither the line nor the band crosses a year that is not published.
  const runs = yearRuns(years, (index) => median(rows[index]) > 0).filter((run) => run.length > 1);
  const points = (run: number[], value: (row: Kpi) => number) => run.map((index) => `${x(index)},${y(value(rows[index]))}`);
  return (
    <figure className="mt-4">
      <div ref={frame} className="h-[13.125rem] max-w-4xl">
        {width > 0 && <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="block">
          {banded && runs.map((run) => <polygon key={run[0]} className="fill-brand-soft"
            points={[...points(run, (row) => Number(row.p75_price_per_m2)), ...points(run, (row) => Number(row.p25_price_per_m2)).reverse()].join(" ")} />)}
          <line x1={0} y1={height - bottom + 6} x2={width} y2={height - bottom + 6} className="stroke-line" strokeWidth="1" />
          {runs.map((run) => <polyline key={run[0]} points={points(run, median).join(" ")} fill="none" className="stroke-brand" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />)}
          {rows.map((row, index) => <g key={row.year}>
            {median(row) > 0 && <>
              <circle cx={x(index)} cy={y(median(row))} r="4" className="fill-bg stroke-brand" strokeWidth="2" />
              {/* Outlined in the colour of the page: on a steep slope the line passes behind the figure, not through it. */}
              {valued.has(index) && <text x={x(index)} y={y(median(row)) - 10} textAnchor="middle" strokeWidth="4" strokeLinejoin="round"
                className="fill-ink stroke-bg text-sm font-semibold [paint-order:stroke]">{money(median(row))}</text>}
            </>}
            {dated.has(index) && <text x={x(index)} y={height - 6} textAnchor="middle" className="fill-ink-2 text-sm">{period(row.year)}</text>}
          </g>)}
        </svg>}
      </div>
      <figcaption className="mt-1 text-sm text-ink-2">
        Prix médian au m², par année.{banded && runs.length > 0 ? " La bande couvre la moitié des ventes : un quart s’est vendu moins cher, un quart plus cher." : ""}
      </figcaption>
    </figure>
  );
}

export function Indicators({ year, period, national, loading, place, placeTitle, history, historyPending, historyFailed, rows, onOpenPlace, onSales, onAllCommunes, onMethod }: {
  year: string; // A year, or "all".
  period: (year: number) => string;
  national: Kpi | undefined;
  loading: boolean; // The figures of the year are being read.
  place: Place | null;
  placeTitle: string;
  history: Kpi[]; // The commune of the place, year by year.
  historyPending: boolean;
  historyFailed: boolean;
  rows: Kpi[]; // The communes of the year, when no place is chosen.
  onOpenPlace: (row: Kpi) => void;
  onSales: (row: Kpi | null, year: number | null) => void; // No row: the place shown.
  onAllCommunes: () => void;
  onMethod: () => void;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ column: KpiSort; direction: "ASC" | "DESC" }>({ column: "transaction_count", direction: "DESC" });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const everyYear = year === "all";
  // Another year is another table: it is read from its first page.
  const [pageYear, setPageYear] = useState(year);
  if (pageYear !== year) { setPageYear(year); setPage(0); }

  const matching = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("fr");
    return term ? rows.filter((item) => item.commune.toLocaleLowerCase("fr").includes(term) || item.insee_code.includes(term) || (item.code_postal ?? "").includes(term)) : rows;
  }, [query, rows]);
  // Fewer communes than the page asked for (figures still being read): it is brought back inside the table.
  const shownPage = Math.min(page, Math.max(0, Math.ceil(matching.length / pageSize) - 1));
  const shown = useMemo(() => {
    const sorted = [...matching].sort((left, right) => {
      const [a, b] = [left[sort.column], right[sort.column]];
      const compared = typeof a === "string" && typeof b === "string" ? a.localeCompare(b, "fr") : Number(a ?? 0) - Number(b ?? 0);
      return sort.direction === "ASC" ? compared : -compared;
    });
    return sorted.slice(shownPage * pageSize, (shownPage + 1) * pageSize);
  }, [matching, shownPage, pageSize, sort]);

  const columns: Array<{ key: KpiSort; label: string; numeric?: boolean }> = [
    { key: "commune", label: "Commune" }, ...(everyYear ? [{ key: "year" as const, label: "Année", numeric: true }] : []),
    { key: "transaction_count", label: "Ventes", numeric: true }, { key: "median_price", label: "Prix médian", numeric: true },
    { key: "median_price_per_m2", label: "Prix médian au m²", numeric: true }, { key: "median_surface", label: "Surface bâtie médiane", numeric: true },
  ];
  const header = (key: KpiSort, label: string, numeric = false) => {
    const active = sort.column === key;
    return <th key={key} scope="col" aria-sort={active ? (sort.direction === "ASC" ? "ascending" : "descending") : undefined} className={numeric ? "num" : ""}>
      <button type="button" className="sort" onClick={() => { setSort({ column: key, direction: active && sort.direction === "ASC" ? "DESC" : "ASC" }); setPage(0); }}>
        {label}<Icon name={active ? (sort.direction === "ASC" ? "arrow-up" : "arrow-down") : "arrow-up-down"} size={14} />
      </button>
    </th>;
  };

  return (
    <div>
      <section aria-labelledby="national-title" className="py-5">
        <h2 id="national-title" className="text-md">France entière, {everyYear ? "toutes les années" : period(Number(year))}</h2>
        <dl className="mt-3 flex flex-wrap gap-x-12 gap-y-4">
          <Figure label="Ventes" value={loading ? <span className="skeleton inline-block h-6 w-28" /> : count(national?.transaction_count)} />
          {!everyYear && <>
            <Figure label="Prix médian" value={loading ? NONE : money(national?.median_price)} note="tous biens confondus" />
            <Figure label="Prix médian au m²" value={loading ? NONE : perM2(national?.median_price_per_m2)} note="ventes d’un seul logement ou local" />
            <Figure label="Surface bâtie médiane" value={loading ? NONE : area(national?.median_surface ?? null)} />
          </>}
        </dl>
        {everyYear && <Note className="mt-3">Un prix médian ne s’additionne pas d’une année à l’autre : choisissez une année pour lire les prix.</Note>}
      </section>

      {place ? (
        <section aria-labelledby="place-title" className="border-t border-line py-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="place-title" className="text-lg">{history[0] ? cityName(history[0].commune) : placeTitle}</h2>
              <p className="mt-1 text-ink-2">Ventes d’un seul logement ou local, tous types confondus. <button type="button" className="link" onClick={onMethod}>Méthode et limites</button></p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn" onClick={onAllCommunes}>Toutes les communes</button>
              <button type="button" className="btn btn-primary" onClick={() => onSales(null, null)}>Voir les ventes</button>
            </div>
          </div>
          {(place.kind === "section" || place.address) && <Note className="mt-3">
            Ces chiffres sont ceux de la commune entière, pas {place.kind === "section" ? "de la section" : "de l’adresse"}. Les ventes, elles, sont cherchées {place.kind === "section" ? "dans la section" : "autour de l’adresse"}.
          </Note>}
          {history.length > 0 ? <>
            <TrendChart rows={history} period={period} label={`Prix médian au mètre carré à ${cityName(history[0].commune)}, par année`} />
            <div className="scroll-x mt-4">
              <table className="data-table max-w-4xl">
                <caption className="sr-only">Chiffres de la commune, année par année</caption>
                <thead><tr>
                  <th scope="col">Année</th><th scope="col" className="num">Ventes</th><th scope="col" className="num">Prix médian</th>
                  <th scope="col" className="num">Prix médian au m²</th><th scope="col" className="num">La moitié des ventes entre</th><th scope="col" className="num">Surface bâtie médiane</th><th />
                </tr></thead>
                <tbody>{[...history].reverse().map((row) => <tr key={row.year} data-trend={`${period(row.year)}:${typeof row.median_price_per_m2 === "number" ? Math.round(row.median_price_per_m2) : ""}`}
                  className={String(row.year) === year ? "is-open" : ""}>
                  <th scope="row" className="whitespace-nowrap font-semibold">{period(row.year)}</th>
                  <td className="num">{count(row.transaction_count)}</td><td className="num">{money(row.median_price)}</td>
                  <td className="num">{perM2(row.median_price_per_m2)}</td><td className="num">{middleHalf(row)}</td><td className="num">{area(row.median_surface ?? null)}</td>
                  <td className="num"><button type="button" className="link" onClick={() => onSales(null, row.year)}>Voir les ventes<span className="sr-only"> de {row.year}</span></button></td>
                </tr>)}</tbody>
              </table>
            </div>
            {historyPending && <p className="mt-2 text-sm text-ink-2" aria-live="polite">Lecture des autres années…</p>}
          </> : <p className="mt-4 text-ink-2" aria-live="polite">{historyPending ? "Lecture des chiffres de la commune…" : historyFailed ? "Les chiffres de cette commune n’ont pas pu être chargés." : "Aucun chiffre n’est publié pour cette commune."}</p>}
        </section>
      ) : (
        <section aria-labelledby="communes-title" className="border-t border-line py-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="communes-title" className="text-md">Communes</h2>
              <p className="num text-sm text-ink-2" aria-live="polite">{loading ? "Lecture des chiffres…" : everyYear ? `${count(matching.length)} lignes, une par commune et par année` : `${count(matching.length)} commune${matching.length > 1 ? "s" : ""}`}</p>
            </div>
            <label className="relative block w-full sm:w-80">
              <span className="sr-only">Filtrer les communes par nom ou code postal</span>
              <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
              <input className="field pl-9" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Nom ou code postal" />
            </label>
          </div>
          <div className="scroll-x mt-3">
            <table className="data-table">
              <thead><tr>
                {columns.slice(0, -1).map((column) => header(column.key, column.label, column.numeric))}
                <th scope="col" className="num">La moitié des ventes entre</th>
                {header("median_surface", "Surface bâtie médiane", true)}
                <th />
              </tr></thead>
              <tbody>
                {shown.map((row) => <tr key={`${row.insee_code}-${row.year}`} className="is-row">
                  <th scope="row" className="text-left font-normal">
                    <button type="button" className="link font-semibold" onClick={() => onOpenPlace(row)}>{cityName(row.commune)}</button>
                    <span className="num ml-2 text-sm text-ink-3">{postcode(row.code_postal) || row.insee_code}</span>
                  </th>
                  {everyYear && <td className="num">{period(row.year)}</td>}
                  <td className="num">{count(row.transaction_count)}</td><td className="num">{money(row.median_price)}</td>
                  <td className="num">{perM2(row.median_price_per_m2)}</td><td className="num">{middleHalf(row)}</td><td className="num">{area(row.median_surface ?? null)}</td>
                  <td className="num"><button type="button" className="link" onClick={() => onSales(row, row.year)}>Voir les ventes<span className="sr-only"> de {cityName(row.commune)}</span></button></td>
                </tr>)}
                {shown.length === 0 && <tr><td colSpan={columns.length + 2} className="py-10 text-center text-ink-2">{loading ? "Lecture des chiffres…" : "Aucune commune ne correspond."}</td></tr>}
              </tbody>
            </table>
          </div>
          {matching.length > 25 && <Pager label="Pages de communes" unit="Communes par page" page={shownPage} pageSize={pageSize} total={matching.length} querying={false} onPage={setPage}
            onPageSize={(size) => { setPageSize(size); setPage(0); }} />}
        </section>
      )}
    </div>
  );
}

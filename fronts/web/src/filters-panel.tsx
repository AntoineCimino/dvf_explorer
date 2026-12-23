/** Filters of the sale search: the usual ones in a bar, all of them in a drawer, the applied ones as tags. */
import { useId, type FormEvent, type ReactNode } from "react";
import { departmentOption } from "./departments.ts";
import { RADII, filterTags, type Filters } from "./filters.ts";
import { distance } from "./format.ts";
import { Icon } from "./icons.tsx";
import { NATURES, PROPERTY_TYPES } from "./sales.ts";
import { ErrorNote, Select, Sheet } from "./ui.tsx";

type Change = <K extends keyof Filters>(key: K, value: Filters[K]) => void;

type Props = {
  filters: Filters; // What is typed, not applied yet.
  onChange: Change;
  onApply: () => void;
  onReset: () => void;
  pending: boolean; // The typed values differ from the applied ones.
  querying: boolean;
  searched: boolean;
  aroundAddress: boolean; // The place is a located address: the search can follow the distance.
  departments: string[];
  department: string;
  onDepartment: (code: string) => void;
  problem: string;
};

function Text({ label, value, onChange, mode = "decimal", placeholder, type = "text", className = "", locked = "" }: {
  label: string; value: string; onChange: (value: string) => void; mode?: "decimal" | "numeric" | "text"; placeholder?: string; type?: string; className?: string;
  locked?: string; // Why the value cannot be changed here; empty when it can.
}) {
  const hint = useId();
  return (
    <div className={className}>
      <label className="block">
        <span className="label">{label}</span>
        <input className="field" type={type} inputMode={type === "date" ? undefined : mode} value={value} placeholder={placeholder}
          disabled={Boolean(locked)} aria-describedby={locked ? hint : undefined} onChange={(event) => onChange(event.target.value)} />
      </label>
      {/* Outside the label: it describes the field, and would be read twice as part of its name. */}
      {locked && <p id={hint} className="mt-1 text-sm text-ink-2">{locked}</p>}
    </div>
  );
}

function Choice({ label, value, onChange, children, className = "" }: {
  label: string; value: string; onChange: (value: string) => void; children: ReactNode; className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      <Select value={value} onChange={(event) => onChange(event.target.value)}>{children}</Select>
    </label>
  );
}

const Types = () => <><option value="">Tous les biens</option>{PROPERTY_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</>;
const Rooms = () => <><option value="">Toutes</option>{[1, 2, 3, 4, 5, 6].map((rooms) => <option key={rooms} value={rooms}>{rooms === 6 ? "6 ou plus" : rooms}</option>)}</>;
const Radii = () => <>{RADII.map((metres) => <option key={metres} value={metres}>À moins de {distance(metres)}</option>)}<option value="">À cette adresse seulement</option></>;

/** The filters most people use. Shown on wide screens; phones open the drawer. */
export function FilterBar({ filters, onChange, onApply, pending, querying, searched, aroundAddress, activeCount, onMore, wide, children }: Props & {
  activeCount: number; onMore: () => void; wide: boolean;
  children?: ReactNode; // Phones: shown beside the button, once the sales are there.
}) {
  const submit = (event: FormEvent) => { event.preventDefault(); onApply(); };
  if (!wide) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={onMore}><Icon name="sliders-horizontal" />Filtres{activeCount > 0 ? ` (${activeCount})` : ""}</button>
        {searched ? children : <button type="button" className="btn btn-primary" disabled={querying} onClick={onApply}>{querying ? "Recherche…" : "Afficher les ventes"}</button>}
      </div>
    );
  }
  return (
    <form className="flex flex-wrap items-end gap-x-3 gap-y-2" onSubmit={submit} aria-label="Filtres principaux">
      {aroundAddress && <Choice label="Distance" value={filters.radius} onChange={(value) => onChange("radius", value)} className="w-48"><Radii /></Choice>}
      <Choice label="Type de bien" value={filters.localType} onChange={(value) => onChange("localType", value)} className="w-52"><Types /></Choice>
      <Choice label="Pièces" value={filters.rooms} onChange={(value) => onChange("rooms", value)} className="w-28"><Rooms /></Choice>
      <fieldset className="flex items-end gap-1.5">
        <legend className="label">Prix (€)</legend>
        <input className="field w-28" inputMode="decimal" placeholder="Minimum" aria-label="Prix minimum en euros" value={filters.minPrice} onChange={(event) => onChange("minPrice", event.target.value)} />
        <input className="field w-28" inputMode="decimal" placeholder="Maximum" aria-label="Prix maximum en euros" value={filters.maxPrice} onChange={(event) => onChange("maxPrice", event.target.value)} />
      </fieldset>
      <fieldset className="flex items-end gap-1.5">
        <legend className="label">Surface bâtie (m²)</legend>
        <input className="field w-24" inputMode="decimal" placeholder="Minimum" aria-label="Surface bâtie minimum en mètres carrés" value={filters.minSurface} onChange={(event) => onChange("minSurface", event.target.value)} />
        <input className="field w-24" inputMode="decimal" placeholder="Maximum" aria-label="Surface bâtie maximum en mètres carrés" value={filters.maxSurface} onChange={(event) => onChange("maxSurface", event.target.value)} />
      </fieldset>
      <button type="button" className="btn" onClick={onMore}><Icon name="sliders-horizontal" />Plus de filtres</button>
      <button type="submit" className={`btn ${pending || !searched ? "btn-primary" : ""}`} disabled={querying || (searched && !pending)}>
        {querying ? "Recherche…" : searched ? "Appliquer" : "Afficher les ventes"}
      </button>
    </form>
  );
}

/** Every filter, grouped. */
export function FilterSheet({ open, onClose, filters, onChange, onApply, onReset, querying, aroundAddress, departments, department, onDepartment, problem, wide }: Props & {
  open: boolean; onClose: () => void; wide: boolean;
}) {
  const group = "mb-2 mt-6 text-base font-semibold first:mt-0";
  return (
    <Sheet open={open} onClose={onClose} title="Filtrer les ventes" full={!wide} footer={<>
      <button type="button" className="btn btn-quiet" onClick={onReset}><Icon name="rotate-ccw" size={16} />Tout effacer</button>
      <button type="submit" form="all-filters" className="btn btn-primary flex-1" disabled={querying}>{querying ? "Recherche…" : "Afficher les ventes"}</button>
    </>}>
      <form id="all-filters" onSubmit={(event) => { event.preventDefault(); onApply(); }}>
        {problem && <ErrorNote className="mb-4">{problem}</ErrorNote>}
        <h3 className={group}>Lieu</h3>
        <div className="grid gap-3">
          <Choice label="Département" value={department} onChange={onDepartment}>
            <option value="all">Toute la France</option>
            {departments.map((code) => <option key={code} value={code}>{departmentOption(code)}</option>)}
          </Choice>
          {aroundAddress && <Choice label="Distance à l’adresse choisie" value={filters.radius} onChange={(value) => onChange("radius", value)}><Radii /></Choice>}
          <Text label="Code postal" mode="numeric" placeholder="Exemple : 75011" value={filters.postalCode} onChange={(value) => onChange("postalCode", value)} />
          {/* With a distance, the sales are those around the chosen address: another text here would be ignored. */}
          <Text label="Numéro et rue" mode="text" placeholder="Exemple : 12 rue de la Paix" value={filters.address} onChange={(value) => onChange("address", value)}
            locked={aroundAddress && filters.radius ? "La recherche se fait autour de cette adresse. Pour une autre adresse, utilisez la barre de recherche." : ""} />
        </div>
        <h3 className={group}>Date de la vente</h3>
        <div className="grid grid-cols-2 gap-3">
          <Text label="À partir du" type="date" value={filters.from} onChange={(value) => onChange("from", value)} />
          <Text label="Jusqu’au" type="date" value={filters.to} onChange={(value) => onChange("to", value)} />
        </div>
        <h3 className={group}>Prix</h3>
        <div className="grid grid-cols-2 gap-3">
          <Text label="Minimum (€)" value={filters.minPrice} onChange={(value) => onChange("minPrice", value)} />
          <Text label="Maximum (€)" value={filters.maxPrice} onChange={(value) => onChange("maxPrice", value)} />
        </div>
        <h3 className={group}>Bien</h3>
        <div className="grid grid-cols-2 gap-3">
          <Choice label="Type de bien" value={filters.localType} onChange={(value) => onChange("localType", value)} className="col-span-2"><Types /></Choice>
          <Choice label="Pièces principales" value={filters.rooms} onChange={(value) => onChange("rooms", value)} className="col-span-2"><Rooms /></Choice>
          <Text label="Surface bâtie min. (m²)" value={filters.minSurface} onChange={(value) => onChange("minSurface", value)} />
          <Text label="Surface bâtie max. (m²)" value={filters.maxSurface} onChange={(value) => onChange("maxSurface", value)} />
          <Text label="Terrain min. (m²)" value={filters.minLand} onChange={(value) => onChange("minLand", value)} />
          <Text label="Terrain max. (m²)" value={filters.maxLand} onChange={(value) => onChange("maxLand", value)} />
        </div>
        <h3 className={group}>Transaction</h3>
        <Choice label="Nature de la transaction" value={filters.mutation} onChange={(value) => onChange("mutation", value)}>
          <option value="">Toutes</option>
          {NATURES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Choice>
        <p className="mt-6 text-sm text-ink-2">Les surfaces portent sur le total de la vente. Chercher dans toute la France demande de lire les données de chaque département : choisir un département ou une commune est bien plus rapide.</p>
      </form>
    </Sheet>
  );
}

/** The applied filters, each removable. */
export function FilterTags({ applied, onRemove, onClear }: {
  applied: Filters; onRemove: (keys: Array<keyof Filters>) => void; onClear: () => void;
}) {
  const tags = filterTags(applied);
  if (!tags.length) return null;
  return (
    <ul aria-label="Filtres appliqués" className="flex flex-wrap items-center gap-2">
      {tags.map((tag) => (
        <li key={tag.keys.join()} className="tag">
          {tag.label}
          <button type="button" onClick={() => onRemove(tag.keys)} aria-label={`Retirer le filtre « ${tag.label} »`}><Icon name="x" size={14} /></button>
        </li>
      ))}
      {tags.length > 1 && <li><button type="button" className="link text-sm" onClick={onClear}>Tout retirer</button></li>}
    </ul>
  );
}

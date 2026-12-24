/** The map of the sales: one pin per parcel, with the price and the colour of the type, or the number of sales placed there. */
import { useEffect, useMemo, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import { count, day, money, plural, shortPrice } from "./format.ts";
import { hoverParcel } from "./hover.ts";
import { Icon, iconShape } from "./icons.tsx";
import { KIND_ICONS, KIND_NAMES } from "./sale-views.tsx";
import { KINDS, MAP_PINS, type Kind, type Pin } from "./sales.ts";

type Point = [number, number];
const REVEAL_ZOOM = 18; // Street level: pins of neighbouring parcels are apart.
type PinMarker = Leaflet.Marker & { pin: Pin };
type Parts = {
  L: typeof Leaflet;
  map: Leaflet.Map;
  cluster: Leaflet.MarkerClusterGroup;
  overlay: Leaflet.LayerGroup;
  markers: Map<string, PinMarker>; // By parcel.
  icon: (pin: Pin) => Leaflet.DivIcon;
};

/**
 * What the pins stand for: every sale of the selection (`placed` of `total` have a position, on `parcels`
 * parcels), or the sales of the page only, while the others are read (`pending`) and for the whole country.
 */
export type MapSales =
  | { all: true; placed: number; total: number; parcels: number; early: boolean } // `early`: some days searched come before the first published position.
  | { all: false; placed: number; total: number; pending: boolean };

const KIND_LABELS = Object.fromEntries(KINDS) as Record<Kind, string>;

/** Text is always set as text: what comes from the data must never be read as HTML. */
function element(className: string, text = "") {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

/** The shape of a property type, for a pin: the colour alone would not tell a flat from a house. Drawn from the shapes placed in the page by the map. */
function kindMark(kind: Kind) {
  const space = "http://www.w3.org/2000/svg";
  const mark = document.createElementNS(space, "svg");
  const attributes = { class: "icon", width: "13", height: "13", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "2.25", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
  for (const [name, value] of Object.entries(attributes)) mark.setAttribute(name, value);
  const shape = document.createElementNS(space, "use");
  shape.setAttribute("href", `#pin-${kind}`);
  mark.append(shape);
  return mark;
}

/** One sale: its price. Several on the same parcel: how many, and the pin opens the most recent. */
function pinElement(pin: Pin) {
  const node = element(`pin kind-${pin.kind}`, pin.sales > 1 ? plural(pin.sales, "vente") : pin.price ? shortPrice(pin.price) : "Prix non publié");
  node.prepend(kindMark(pin.kind));
  node.dataset.parcel = pin.parcel;
  if (pin.sales === 1) node.dataset.sale = pin.sale.sale_key;
  return node;
}

const pinTitle = (pin: Pin) => pin.sales > 1
  ? `${plural(pin.sales, "vente")}, la plus récente le ${day(pin.day)}`
  : `${pin.price ? money(pin.price) : "Prix non publié"}, ${KIND_LABELS[pin.kind]}, vendu le ${day(pin.day)}`;

export function SaleMap({ pins, sales, selected, onSelect, viewKey, centre, near, wheel, since, className = "" }: {
  pins: Pin[];
  sales: MapSales;
  selected: string | null; // The parcel of the open sale.
  onSelect: (pin: Pin) => void;
  viewKey: string; // Changes with the search, not with the page: the map then frames the sales again.
  centre?: Point; // The address or the place that was searched.
  near?: { centre: Point; radius: number };
  wheel: boolean; // Zoom with the wheel: only where the map does not scroll with the page.
  since: string; // "juillet 2021": first month with published positions.
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const parts = useRef<Parts | null>(null);
  const select = useRef(onSelect);
  const framed = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { select.current = onSelect; }, [onSelect]);

  useEffect(() => {
    let cancelled = false;
    let map: Leaflet.Map | null = null;
    let observer: ResizeObserver | null = null;
    (async () => {
      const { default: L } = await import("leaflet");
      Object.assign(window, { L }); // The cluster plugin extends the global Leaflet object.
      await import("leaflet.markercluster");
      if (cancelled || !host.current) return;
      map = L.map(host.current, { scrollWheelZoom: wheel, zoomControl: false }).setView([46.6, 2.4], 5);
      L.control.zoom({ position: "bottomright", zoomInTitle: "Zoomer", zoomOutTitle: "Dézoomer" }).addTo(map);
      map.attributionControl.setPrefix(false);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      }).addTo(map);
      const PinIcon = L.DivIcon.extend({
        options: { className: "pin-host", iconSize: [0, 0], html: false },
        // Built when the pin comes into view: thirty thousand elements made up front would freeze the page.
        createIcon(this: Leaflet.DivIcon & { options: { pin: Pin } }, old?: HTMLElement) {
          const icon = L.DivIcon.prototype.createIcon.call(this, old);
          icon.replaceChildren(pinElement(this.options.pin));
          icon.title = pinTitle(this.options.pin);
          return icon;
        },
      }) as unknown as new (options: { pin: Pin }) => Leaflet.DivIcon;
      const cluster = L.markerClusterGroup({
        showCoverageOnHover: false,
        maxClusterRadius: 48,
        // A group shows the sales it holds, not its parcels.
        iconCreateFunction: (group) => L.divIcon({ className: "cluster-host", iconSize: [36, 36],
          html: element("cluster", count(group.getAllChildMarkers().reduce((sum, marker) => sum + (marker as PinMarker).pin.sales, 0))) }),
      });
      // One listener for every pin, on their group: thirty thousand pins would each carry five otherwise.
      const pinOf = (event: Leaflet.LeafletEvent) => (event.propagatedFrom as PinMarker | undefined)?.pin;
      const open = (event: Leaflet.LeafletEvent) => { const pin = pinOf(event); if (pin) select.current(pin); };
      cluster.on("click", open);
      // The library opens only its own bubbles with the keyboard: a pin is a button, Enter and Space open the sale.
      cluster.on("keypress", (event) => {
        const { originalEvent } = event as Leaflet.LeafletKeyboardEvent;
        if (originalEvent.key !== "Enter" && originalEvent.key !== " ") return;
        originalEvent.preventDefault();
        open(event);
      });
      cluster.on("mouseover", (event) => hoverParcel(pinOf(event)?.parcel ?? null));
      cluster.on("mouseout", () => hoverParcel(null));
      map.addLayer(cluster);
      parts.current = { L, map, cluster, overlay: L.layerGroup().addTo(map), markers: new Map(), icon: (pin) => new PinIcon({ pin }) };
      // The map is laid out late, hidden on phones, and resized with the window.
      observer = new ResizeObserver(() => { if (host.current?.offsetWidth) map?.invalidateSize({ pan: false }); });
      observer.observe(host.current);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      observer?.disconnect();
      map?.remove();
      parts.current = null;
      framed.current = null;
      setReady(false);
    };
  }, [wheel]);

  const everySale = sales.all;
  useEffect(() => {
    const current = parts.current;
    if (!ready || !current) return;
    const { L, map, cluster, overlay, markers, icon } = current;
    // Only what changed is drawn again: another page of a search keeps the thousands of pins of its selection.
    const wanted = new Map(pins.map((pin) => [pin.parcel, pin]));
    const gone = [...markers.values()].filter((marker) => wanted.get(marker.pin.parcel) !== marker.pin);
    if (gone.length === markers.size) cluster.clearLayers();
    else cluster.removeLayers(gone);
    for (const marker of gone) markers.delete(marker.pin.parcel);
    const added = pins.filter((pin) => !markers.has(pin.parcel))
      .map((pin): PinMarker => Object.assign(L.marker([pin.latitude, pin.longitude], { icon: icon(pin), riseOnHover: true }), { pin }));
    for (const marker of added) markers.set(marker.pin.parcel, marker);
    if (added.length) cluster.addLayers(added); // In one call: added one by one, the groups would be worked out again for each pin.
    overlay.clearLayers();
    if (near) L.circle(near.centre, { radius: near.radius, className: "near-circle", interactive: false }).addTo(overlay);
    if (centre) L.marker(centre, { icon: L.divIcon({ className: "pin-host", html: element("pin-here"), iconSize: [0, 0] }), interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(overlay);
    // Framed once per search, and once more when the pins of its whole selection replace those of the page: its extent
    // is known only then. Another page, or a sale opened: the visitor keeps the view.
    const frame = everySale && !near ? `${viewKey} (every sale)` : viewKey;
    if (framed.current === frame) return;
    if (near) map.fitBounds(L.latLng(near.centre).toBounds(near.radius * 2.3), { animate: false });
    else if (pins.length) map.fitBounds(L.latLngBounds(pins.map((pin): Point => [pin.latitude, pin.longitude])), { padding: [48, 48], maxZoom: 17, animate: false });
    else { if (centre) map.setView(centre, 13, { animate: false }); return; } // Framed again when the sales arrive.
    framed.current = frame;
  }, [ready, pins, everySale, centre, near, viewKey]);

  useEffect(() => {
    const current = parts.current;
    if (!ready || !current) return;
    const { map, cluster, markers } = current;
    const marker = selected ? markers.get(selected) : undefined;
    // Pins are drawn again when groups open or close: mark the open sale, or the group that holds it, each time.
    const mark = () => {
      try {
        for (const element of host.current?.querySelectorAll(".is-open") ?? []) element.classList.remove("is-open");
        if (!marker) return;
        const shownAs = cluster.getVisibleParent(marker);
        // Parcels at the same place stay grouped at any zoom: spread the group to show the sale.
        if (shownAs && shownAs !== marker && map.getZoom() >= REVEAL_ZOOM) (shownAs as Leaflet.MarkerCluster).spiderfy();
        cluster.getVisibleParent(marker)?.getElement()?.firstElementChild?.classList.add("is-open");
      } catch (error) { console.error(error); } // A highlight must never break the map.
    };
    if (marker) {
      marker.setZIndexOffset(1000);
      map.invalidateSize({ pan: false }); // A panel may have just opened beside the map.
      // Not the library's own "zoom to show": it leaves a listener behind when the sales change meanwhile.
      if (cluster.getVisibleParent(marker) !== marker) map.setView(marker.getLatLng(), Math.max(map.getZoom(), REVEAL_ZOOM));
      else if (!map.getBounds().pad(-0.15).contains(marker.getLatLng())) map.panTo(marker.getLatLng());
    }
    mark();
    cluster.on("animationend spiderfied", mark);
    map.on("zoomend moveend", mark);
    return () => { marker?.setZIndexOffset(0); cluster.off("animationend spiderfied", mark); map.off("zoomend moveend", mark); };
  }, [ready, pins, selected]);

  // The sales the pins stand for: with a limit on the pins, or a sale opened from a link, not the count of the selection.
  const drawn = useMemo(() => pins.reduce((sum, pin) => sum + pin.sales, 0), [pins]);
  const counted = sales.placed === sales.total ? plural(sales.placed, "vente") : `${count(sales.placed)} des ${plural(sales.total, "vente")}`;
  const before = sales.all && sales.early && since ? ` Avant ${since}, une vente est placée quand sa parcelle a été vendue depuis.` : "";
  return (
    <div className={`map-frame ${className}`}>
      <div ref={host} className="absolute inset-0" role="region" aria-label={sales.all ? "Carte des ventes" : "Carte des ventes de cette page"} />
      {/* Shapes of the property types, drawn once and reused by every pin. */}
      <svg className="hidden" aria-hidden="true">
        {KINDS.map(([kind]) => <symbol key={kind} id={`pin-${kind}`} viewBox="0 0 24 24">{iconShape(KIND_ICONS[kind])}</symbol>)}
      </svg>
      <ul className="menu absolute left-2 top-2 z-[800] flex max-w-[calc(100%-1rem)] flex-wrap gap-x-3 gap-y-0.5 px-2.5 py-1.5 text-sm shadow-none" aria-label="Types de bien sur la carte">
        {KINDS.map(([kind]) => <li key={kind} className={`kind kind-${kind}`}><Icon name={KIND_ICONS[kind]} size={14} />{KIND_NAMES[kind]}</li>)}
      </ul>
      {/* Beside the zoom buttons, not over the middle of the map: the address searched is marked there. */}
      {sales.total > 0 && (
        <p className="menu num absolute bottom-2 left-2 z-[800] max-w-[calc(100%-8rem)] whitespace-normal px-2.5 py-1 text-sm shadow-none" data-map-count={drawn}
          {...(!sales.all && sales.pending ? { "data-map-pending": "" } : {})}>
          {sales.all && sales.parcels > MAP_PINS ? `La carte montre ${count(MAP_PINS)} parcelles sur ${count(sales.parcels)}, celles des ventes les plus récentes. Choisissez une commune ou un filtre pour voir les autres.`
            : sales.placed > 0 ? <>{counted} {sales.all ? "sur la carte" : "de cette page"}<span className="text-ink-2">, repère sur la parcelle{before && "."}</span>{before}</>
            : !sales.all && sales.pending ? "Recherche des positions…"
            : sales.all ? `Aucune vente de cette sélection n’est située sur la carte.${before}`
            : `Aucune vente de cette page n’est située sur la carte.${since ? ` Les positions ne sont disponibles que depuis ${since}.` : ""}`}
        </p>
      )}
    </div>
  );
}

/** The map of the sales of the page: one pin per sale, with its price and the colour of its type. */
import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import { count, day, money, plural, shortPrice } from "./format.ts";
import { hoverSale } from "./hover.ts";
import { Icon, iconShape } from "./icons.tsx";
import { KIND_ICONS, KIND_NAMES } from "./sale-views.tsx";
import { KINDS, saleKind, type Kind, type Sale } from "./sales.ts";

type Point = [number, number];
const REVEAL_ZOOM = 18; // Street level: pins of neighbouring parcels are apart.
type Parts = {
  L: typeof Leaflet;
  map: Leaflet.Map;
  cluster: Leaflet.MarkerClusterGroup;
  overlay: Leaflet.LayerGroup;
  markers: Map<string, Leaflet.Marker>;
};

/** Text is always set as text: an address comes from the data and must never be read as HTML. */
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

export function SaleMap({ sales, selected, onSelect, viewKey, centre, near, wheel, since, className = "" }: {
  sales: Sale[];
  selected: string | null;
  onSelect: (sale: Sale) => void;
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
      const cluster = L.markerClusterGroup({
        showCoverageOnHover: false,
        maxClusterRadius: 48,
        iconCreateFunction: (group) => L.divIcon({ className: "cluster-host", html: element("cluster", String(group.getChildCount())), iconSize: [36, 36] }),
      });
      map.addLayer(cluster);
      parts.current = { L, map, cluster, overlay: L.layerGroup().addTo(map), markers: new Map() };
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

  useEffect(() => {
    const current = parts.current;
    if (!ready || !current) return;
    const { L, map, cluster, overlay, markers } = current;
    cluster.clearLayers();
    overlay.clearLayers();
    markers.clear();
    const points: Point[] = [];
    for (const sale of sales) {
      if (sale.latitude === null || sale.longitude === null) continue;
      const kind = saleKind(sale);
      const pin = element(`pin kind-${kind}`, sale.price ? shortPrice(sale.price) : "Prix non publié");
      pin.prepend(kindMark(kind));
      pin.dataset.sale = sale.key;
      const marker = L.marker([sale.latitude, sale.longitude], {
        icon: L.divIcon({ className: "pin-host", html: pin, iconSize: [0, 0] }),
        title: `${money(sale.price)}, ${sale.label}, ${sale.addresses[0] ?? sale.commune}, vendu le ${day(sale.date)}`,
        riseOnHover: true,
      });
      marker.on("click", () => select.current(sale));
      // The library opens only its own bubbles with the keyboard: a pin is a button, Enter and Space open the sale.
      marker.on("keypress", ({ originalEvent }: Leaflet.LeafletKeyboardEvent) => {
        if (originalEvent.key !== "Enter" && originalEvent.key !== " ") return;
        originalEvent.preventDefault();
        select.current(sale);
      });
      marker.on("mouseover", () => hoverSale(sale.key));
      marker.on("mouseout", () => hoverSale(null));
      markers.set(sale.key, marker);
      cluster.addLayer(marker);
      points.push([sale.latitude, sale.longitude]);
    }
    if (near) L.circle(near.centre, { radius: near.radius, className: "near-circle", interactive: false }).addTo(overlay);
    if (centre) L.marker(centre, { icon: L.divIcon({ className: "pin-host", html: element("pin-here"), iconSize: [0, 0] }), interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(overlay);
    if (framed.current === viewKey) return; // Another page of the same search: the visitor keeps the view.
    if (near) map.fitBounds(L.latLng(near.centre).toBounds(near.radius * 2.3), { animate: false });
    else if (points.length) map.fitBounds(L.latLngBounds(points), { padding: [48, 48], maxZoom: 17, animate: false });
    else { if (centre) map.setView(centre, 13, { animate: false }); return; } // Framed again when the sales arrive.
    framed.current = viewKey;
  }, [ready, sales, centre, near, viewKey]);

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
        // Sales of the same parcel stay grouped at any zoom: spread the group to show the sale.
        if (shownAs && shownAs !== marker && map.getZoom() >= REVEAL_ZOOM) (shownAs as Leaflet.MarkerCluster).spiderfy();
        cluster.getVisibleParent(marker)?.getElement()?.firstElementChild?.classList.add("is-open");
      } catch (error) { console.error(error); } // A highlight must never break the map.
    };
    for (const [key, item] of markers) item.setZIndexOffset(key === selected ? 1000 : 0);
    if (marker) {
      map.invalidateSize({ pan: false }); // A panel may have just opened beside the map.
      // Not the library's own "zoom to show": it leaves a listener behind when the sales change meanwhile.
      if (cluster.getVisibleParent(marker) !== marker) map.setView(marker.getLatLng(), Math.max(map.getZoom(), REVEAL_ZOOM));
      else if (!map.getBounds().pad(-0.15).contains(marker.getLatLng())) map.panTo(marker.getLatLng());
    }
    mark();
    cluster.on("animationend spiderfied", mark);
    map.on("zoomend moveend", mark);
    return () => { cluster.off("animationend spiderfied", mark); map.off("zoomend moveend", mark); };
  }, [ready, sales, selected]);

  const located = sales.filter((sale) => sale.latitude !== null && sale.longitude !== null).length;
  return (
    <div className={`map-frame ${className}`}>
      <div ref={host} className="absolute inset-0" role="region" aria-label="Carte des ventes de cette page" />
      {/* Shapes of the property types, drawn once and reused by every pin. */}
      <svg className="hidden" aria-hidden="true">
        {KINDS.map(([kind]) => <symbol key={kind} id={`pin-${kind}`} viewBox="0 0 24 24">{iconShape(KIND_ICONS[kind])}</symbol>)}
      </svg>
      <ul className="menu absolute left-2 top-2 z-[800] flex max-w-[calc(100%-1rem)] flex-wrap gap-x-3 gap-y-0.5 px-2.5 py-1.5 text-sm shadow-none" aria-label="Types de bien sur la carte">
        {KINDS.map(([kind]) => <li key={kind} className={`kind kind-${kind}`}><Icon name={KIND_ICONS[kind]} size={14} />{KIND_NAMES[kind]}</li>)}
      </ul>
      {sales.length > 0 && located > 0 && (
        <p className="menu num absolute bottom-2 left-2 z-[800] max-w-[calc(100%-8rem)] whitespace-normal px-2.5 py-1 text-sm shadow-none" data-map-count={located}>
          {located === sales.length ? `${plural(located, "vente")} de cette page` : `${count(located)} des ${plural(sales.length, "vente")} de cette page`}
          <span className="text-ink-2">, repère sur la parcelle</span>
        </p>
      )}
      {/* The map is still shown for the address searched, or for the view kept from another page of the same
          search. Beside the count, not over the middle of the map: the address is marked there. */}
      {sales.length > 0 && located === 0 && (
        <p className="menu absolute bottom-2 left-2 z-[800] max-w-[calc(100%-8rem)] whitespace-normal px-2.5 py-1 text-sm shadow-none" data-map-count="0">
          Aucune vente de cette page n’est située sur la carte.{since ? ` Les positions ne sont disponibles que depuis ${since}.` : ""}
        </p>
      )}
    </div>
  );
}

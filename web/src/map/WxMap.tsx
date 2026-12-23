// Shared map: a recolored dark basemap, a home marker, and a context that lets
// <GeoLayer> children add their data. Layers register a `describe` function so a
// tap on the map can list everything under the finger.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AttributionControl,
  Map as MlMap,
  Marker,
  Popup,
  setWorkerUrl,
  type LngLatLike,
  type MapGeoJSONFeature,
  type StyleSpecification,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Home } from '../lib/settings';
import { ensureHatchPatterns, ensureStormIcons } from './patterns';
import { pickHere, pickItems, type Pickable, type PickItem, type Picks } from './picks';
import './map.css';

setWorkerUrl(workerUrl);

const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const CONUS: [[number, number], [number, number]] = [
  [-125, 24],
  [-66.5, 49.5],
];

/** Where the Radar screen opens, in zoom; the Now screen's radar picture matches it. */
export const RADAR_ZOOM = 7;

/** Hue means hazard: strip the basemap down to the app's dusk blue-grays. */
function tuneBasemap(map: MlMap) {
  const set = (layer: string, prop: string, value: unknown) => {
    if (map.getLayer(layer)) map.setPaintProperty(layer, prop as any, value as any);
  };
  set('background', 'background-color', '#2a3042');
  set('water', 'fill-color', '#212637');
  set('waterway', 'line-color', '#212637');
  set('landcover_wood', 'fill-color', '#2d3346');
  set('landuse_park', 'fill-color', '#2d3346');
  set('landuse_residential', 'fill-color', '#2f3548');
  set('building', 'fill-color', '#262b3c');
  set('aeroway-area', 'fill-color', '#262b3c');
  set('road_area_pier', 'fill-color', '#262b3c');
  set('boundary_state', 'line-color', 'rgba(183,187,200,0.55)');
  set('boundary_country_z0-4', 'line-color', 'rgba(183,187,200,0.8)');
  set('boundary_country_z5-', 'line-color', 'rgba(183,187,200,0.8)');
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'symbol' && layer.id.startsWith('place')) {
      set(layer.id, 'text-color', '#b7bbc8');
      set(layer.id, 'text-halo-color', '#2a3042');
    }
    // The dark style draws roads and rails near black, for near-black land. On Dusk that
    // reads as heavy ink, so keep them a shade darker than the land, casings a shade lighter.
    if (layer.type === 'line' && /^(highway|railway|aeroway|road)/.test(layer.id)) {
      set(layer.id, 'line-color', layer.id.includes('casing') ? '#3a4156' : '#232839');
    }
  }
}

interface Registered extends Pickable<MapGeoJSONFeature> {
  layerIds: string[];
}

interface MapContextValue {
  map: MlMap;
  register: (key: string, entry: Registered) => () => void;
  /** bring an open popup in line with what the map shows now; layers call it when they change */
  refreshPopup: () => void;
  /** first basemap label layer; data drawn under labels goes before it */
  labelLayer: string | undefined;
  /** first state/country border layer; filled areas go under the borders */
  boundaryLayer: string | undefined;
}

const MapContext = createContext<MapContextValue | null>(null);

export function useWxMap() {
  return useContext(MapContext);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function popupHtml(items: PickItem[]) {
  return items
    .slice(0, 6)
    .map(
      (i) =>
        `<div class="wx-popup__item"><span class="wx-popup__swatch" style="background:${escapeHtml(
          i.color ?? 'transparent',
        )}"></span><div><div class="wx-popup__title">${escapeHtml(i.title)}</div>${
          i.detail ? `<div class="wx-popup__detail">${escapeHtml(i.detail)}</div>` : ''
        }</div></div>`,
    )
    .join('');
}

interface Props {
  /** marked with a dot */
  home: Home | null;
  /** where the map opens: another place being looked at (marked with a ring), else home */
  place?: Home | null;
  /** zoom used when centering on the place; without one the map shows the lower 48 */
  homeZoom?: number;
  className?: string;
  label: string;
  children?: ReactNode;
  /** changes to this value fly the map to a feature's bounds */
  focus?: { bounds: [[number, number], [number, number]]; key: string } | null;
  /** where the attribution sits; full-screen maps move it clear of floating panels */
  attribution?: 'bottom-right' | 'top-right';
  /** the map shares a scrolling page; on narrow screens a one-finger drag scrolls the page instead of the map */
  pageScroll?: boolean;
  /** how much of the map's top and bottom is under floating panels right now, so popups keep clear of them */
  covered?: () => { top: number; bottom: number };
  /** false for a picture of the map that can't be moved or tapped (the Now screen's radar picture) */
  interactive?: boolean;
}

export function WxMap({
  home,
  place = home,
  homeZoom = 5.2,
  className,
  label,
  children,
  focus,
  attribution = 'bottom-right',
  pageScroll = false,
  covered,
  interactive = true,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [ctx, setCtx] = useState<MapContextValue | null>(null);
  const registry = useRef(new Map<string, Registered>());
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  useEffect(() => {
    const map = new MlMap({
      container: container.current!,
      style: STYLE,
      bounds: place ? undefined : CONUS,
      center: place ? ([place.lon, place.lat] as LngLatLike) : undefined,
      zoom: place ? homeZoom : undefined,
      maxPitch: 0,
      interactive,
      dragRotate: false,
      touchPitch: false,
      // on phones the map sits inside a scrolling page: one finger scrolls the page, two move the map
      cooperativeGestures: pageScroll && window.matchMedia('(max-width: 899px)').matches,
      attributionControl: false,
      fadeDuration: 0,
    });
    map.addControl(new AttributionControl({ compact: true }), attribution);
    if (import.meta.env.DEV) (window as unknown as { __wxmap: MlMap }).__wxmap = map; // for debugging in the console
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();

    const markers: Marker[] = [];
    const mark = (at: Home, className: string, name: string) => {
      const el = document.createElement('div');
      el.className = className;
      el.setAttribute('aria-label', name);
      markers.push(new Marker({ element: el }).setLngLat([at.lon, at.lat]).addTo(map));
    };
    if (home) mark(home, 'home-marker', 'Home');
    if (place && place !== home) mark(place, 'place-marker', place.label);

    // closeOnClick would also close the popup that the same tap just opened
    const popup = new Popup({ closeButton: true, closeOnClick: false, maxWidth: '300px', className: 'wx-popup' });
    let picks: Picks<MapGeoJSONFeature> | null = null;
    let body: HTMLElement | null = null;
    let shown = '';
    map.on('click', (e) => {
      picks = pickHere(registry.current, e.lngLat.lng, e.lngLat.lat, (key) => {
        const layers = registry.current.get(key)!.layerIds.filter((id) => map.getLayer(id));
        return layers.length ? map.queryRenderedFeatures(e.point, { layers }) : [];
      });
      const items = pickItems(registry.current, picks);
      if (!items.length || (popup.isOpen() && items.every((i) => i.quiet))) {
        popup.remove();
        return;
      }
      shown = popupHtml(items);
      body = document.createElement('div');
      body.innerHTML = shown;
      const { top, bottom } = coveredRef.current?.() ?? { top: 0, bottom: 0 };
      popup.setPadding({ top, bottom, left: 0, right: 0 });
      popup.setLngLat(e.lngLat).setDOMContent(body).addTo(map);
      // high on the map it opens downward: move the map so it fits between the panels
      const { y } = e.point;
      const { offsetHeight } = popup.getElement();
      const lowest = map.getContainer().clientHeight - bottom - offsetHeight - 8;
      const fit = Math.max(top, Math.min(y, lowest));
      if (y < offsetHeight + top && fit !== y) map.panBy([0, y - fit], { duration: 250 });
    });
    const refreshPopup = () => {
      if (!popup.isOpen() || !picks || !body) return;
      const items = pickItems(registry.current, picks);
      if (!items.length) {
        popup.remove();
        return;
      }
      const html = popupHtml(items);
      if (html === shown) return;
      shown = html;
      // only the text changes, so keyboard focus stays where it is
      body.innerHTML = html;
      popup.setLngLat([picks.lng, picks.lat]);
    };

    // the basemap references a few POI icons it doesn't ship; give them an empty image
    map.on('styleimagemissing', (e) => {
      if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });

    // 'style.load' fires as soon as the style is parsed; 'load' would wait for every tile
    let basemap: StyleSpecification | null = null;
    const start = () => {
      if (!basemap) {
        tuneBasemap(map);
        basemap = map.getStyle();
      }
      ensureHatchPatterns(map);
      ensureStormIcons(map);
      const layers = map.getStyle().layers;
      const labelLayer = layers.find((l) => l.type === 'symbol')?.id;
      const boundaryLayer = layers.find((l) => l.id.startsWith('boundary'))?.id ?? labelLayer;
      setCtx({
        map,
        labelLayer,
        boundaryLayer,
        register: (key, entry) => {
          registry.current.set(key, entry);
          return () => registry.current.delete(key);
        },
        refreshPopup,
      });
    };
    map.once('style.load', start);

    // Phones take back graphics memory from apps in the background. MapLibre then restores its
    // own layers but not the radar, which would look like clear skies, and restores the others
    // as they were when it was lost. So start again from the plain basemap: every layer adds itself back.
    map.on('webglcontextlost', () => basemap && setCtx(null));
    map.on('webglcontextrestored', () => {
      if (!basemap) return; // lost before the map first loaded: 'style.load' is still to come
      map.once('style.load', start);
      map.setStyle(basemap, { diff: false });
    });

    return () => {
      setCtx(null);
      markers.forEach((m) => m.remove());
      map.remove();
    };
    // the map is created once per screen; place changes remount the screen (App keys it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ctx && focus) ctx.map.fitBounds(focus.bounds, { padding: 48, maxZoom: 8, duration: 600 });
  }, [ctx, focus]);

  return (
    <div className={`wxmap ${className ?? ''}`}>
      <div ref={container} className="wxmap__canvas" role="region" aria-label={label} />
      {ctx && <MapContext.Provider value={ctx}>{children}</MapContext.Provider>}
    </div>
  );
}

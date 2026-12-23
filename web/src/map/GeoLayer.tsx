import { useEffect, useRef } from 'react';
import type {
  CircleLayerSpecification,
  FillLayerSpecification,
  FilterSpecification,
  GeoJSONSource,
  LineLayerSpecification,
  MapGeoJSONFeature,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import { hasFeature, type PickItem } from './picks';
import { useWxMap } from './WxMap';

export type FeatureCollection = { type: 'FeatureCollection'; features: any[] };

interface Props {
  id: string;
  data: FeatureCollection | null | undefined;
  fill?: FillLayerSpecification['paint'];
  fillFilter?: FilterSpecification;
  line?: LineLayerSpecification['paint'];
  lineFilter?: FilterSpecification;
  circle?: CircleLayerSpecification['paint'];
  /** labels or icons */
  symbol?: { layout: SymbolLayerSpecification['layout']; paint?: SymbolLayerSpecification['paint'] };
  /** draw under the basemap's borders or place names instead of on top of everything */
  below?: 'boundaries' | 'labels';
  visible?: boolean;
  describe?: (feature: MapGeoJSONFeature) => PickItem | null;
}

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

/** One GeoJSON source with optional fill, line and circle layers. Paint is fixed at mount. */
export function GeoLayer({ id, data, fill, fillFilter, line, lineFilter, circle, symbol, below, visible = true, describe }: Props) {
  const ctx = useWxMap();
  // taps read the latest describe function, so popups never show stale data
  const describeRef = useRef(describe);
  describeRef.current = describe;
  const shownRef = useRef<FeatureCollection | null>(null);
  shownRef.current = visible ? (data ?? null) : null;

  useEffect(() => {
    if (!ctx) return;
    const { map } = ctx;
    const before = below === 'boundaries' ? ctx.boundaryLayer : below === 'labels' ? ctx.labelLayer : undefined;
    map.addSource(id, { type: 'geojson', data: EMPTY });
    const ids: string[] = [];
    if (fill) {
      map.addLayer({ id: `${id}-fill`, type: 'fill', source: id, paint: fill, ...(fillFilter && { filter: fillFilter }) }, before);
      ids.push(`${id}-fill`);
    }
    if (line) {
      map.addLayer({ id: `${id}-line`, type: 'line', source: id, paint: line, ...(lineFilter && { filter: lineFilter }) }, before);
      ids.push(`${id}-line`);
    }
    if (circle) {
      map.addLayer({ id: `${id}-circle`, type: 'circle', source: id, paint: circle }, before);
      ids.push(`${id}-circle`);
    }
    if (symbol) {
      map.addLayer({ id: `${id}-symbol`, type: 'symbol', source: id, layout: symbol.layout, paint: symbol.paint ?? {} }, before);
      ids.push(`${id}-symbol`);
    }
    const unregister = ctx.register(id, {
      layerIds: ids,
      describe: describe ? (f) => describeRef.current?.(f) ?? null : undefined,
      has: (f) => hasFeature(shownRef.current?.features ?? [], f),
    });
    return () => {
      unregister();
      if (!map.getStyle()) return; // map already removed
      for (const layer of ids) if (map.getLayer(layer)) map.removeLayer(layer);
      if (map.getSource(id)) map.removeSource(id);
    };
    // paint and filters are fixed for the life of the layer; remount with a new key to change them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, id]);

  useEffect(() => {
    if (!ctx) return;
    (ctx.map.getSource(id) as GeoJSONSource | undefined)?.setData((data ?? EMPTY) as any);
    ctx.refreshPopup();
  }, [ctx, id, data]);

  useEffect(() => {
    if (!ctx) return;
    for (const suffix of ['fill', 'line', 'circle', 'symbol']) {
      const layer = `${id}-${suffix}`;
      if (ctx.map.getLayer(layer)) ctx.map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
    }
    ctx.refreshPopup();
  }, [ctx, id, visible]);

  return null;
}

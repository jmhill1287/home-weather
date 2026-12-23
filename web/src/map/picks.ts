// What a map popup says: everything under the finger when the map was tapped, kept in
// step with the map while the popup stays open. No map library here, so it runs in tests.

export interface PickItem {
  title: string;
  detail?: string;
  color?: string;
  /** not worth moving an open popup for: a tap that finds nothing else closes it instead */
  quiet?: boolean;
}

/** A drawn feature, as far as popups care */
export interface PickedFeature {
  properties: Record<string, any>;
}

export interface Pickable<F extends PickedFeature = PickedFeature> {
  describe?: (feature: F) => PickItem | null;
  /** whether a feature tapped earlier is still on the map */
  has?: (feature: F) => boolean;
  /** for layers that aren't GeoJSON features (radar): describe the point itself */
  pickAt?: (lng: number, lat: number) => PickItem | null;
  /** what to say when `pickAt` had something here at the tap, but no longer does */
  noneAt?: (lng: number, lat: number) => PickItem | null;
}

/** An open popup: where it points, and which layers had something there */
export interface Picks<F extends PickedFeature = PickedFeature> {
  lng: number;
  lat: number;
  features: Map<string, F[]>;
  points: Set<string>;
}

/** Look up everything under a tap. `featuresOf` finds a layer's features at the point. */
export function pickHere<F extends PickedFeature>(
  layers: Map<string, Pickable<F>>,
  lng: number,
  lat: number,
  featuresOf: (key: string) => F[],
): Picks<F> {
  const picks: Picks<F> = { lng, lat, features: new Map(), points: new Set() };
  for (const [key, layer] of layers) {
    if (layer.pickAt) {
      if (layer.pickAt(lng, lat)) picks.points.add(key);
    } else if (layer.describe) picks.features.set(key, featuresOf(key));
  }
  return picks;
}

/** The popup's lines as the map stands now, topmost layer first. */
export function pickItems<F extends PickedFeature>(layers: Map<string, Pickable<F>>, picks: Picks<F>): PickItem[] {
  const items: PickItem[] = [];
  // newest layers draw on top, so list them first
  for (const [key, layer] of [...layers].reverse()) {
    if (layer.pickAt) {
      const item = layer.pickAt(picks.lng, picks.lat) ?? (picks.points.has(key) ? layer.noneAt?.(picks.lng, picks.lat) : null);
      if (item) items.push(item);
      continue;
    }
    const seen = new Set<string>();
    for (const feature of picks.features.get(key) ?? []) {
      if (layer.has && !layer.has(feature)) continue;
      const item = layer.describe?.(feature);
      const id = item && `${item.title}|${item.detail}`;
      if (item && !seen.has(id!)) {
        seen.add(id!);
        items.push(item);
      }
    }
  }
  return items;
}

/** Whether a feature read back from the map is one of these. Nested values come back as text, so they're skipped. */
export function hasFeature(features: PickedFeature[], picked: PickedFeature) {
  return features.some((f) =>
    Object.entries(picked.properties).every(([k, v]) => typeof f.properties?.[k] === 'object' || f.properties?.[k] === v),
  );
}

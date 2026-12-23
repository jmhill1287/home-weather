// Storm cells from the radar's storm tracking (SCIT), tornado vortex signatures and
// mesocyclones, turned into map features, plus each cell's motion and how close its
// forecast track comes to home.
import type { StormDetails, StormFeature, StormProduct } from './level3';

const R = 6371;
const toRad = Math.PI / 180;

/** km east / north of the radar → [lon, lat] */
function lonLat(origin: { lat: number; lon: number }, x: number, y: number): [number, number] {
  const δ = Math.hypot(x, y) / R;
  const θ = Math.atan2(x, y);
  const φ1 = origin.lat * toRad;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = origin.lon * toRad + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [λ2 / toRad, φ2 / toRad];
}

/** [lon, lat] → km east / north of the radar (equirectangular; fine within radar range) */
function relative(origin: { lat: number; lon: number }, lon: number, lat: number): [number, number] {
  return [(lon - origin.lon) * toRad * R * Math.cos(origin.lat * toRad), (lat - origin.lat) * toRad * R];
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export interface Motion {
  kmh: number;
  /** compass direction the storm is moving toward */
  toward: string;
}

export function motion(cell: StormFeature): Motion | null {
  const n = cell.forecast.length;
  if (!n) return null;
  const [fx, fy] = cell.forecast[n - 1];
  const km = Math.hypot(fx - cell.x, fy - cell.y);
  const bearing = (Math.atan2(fx - cell.x, fy - cell.y) / toRad + 360) % 360;
  return { kmh: km / ((15 * n) / 60), toward: COMPASS[Math.round(bearing / 45) % 8] };
}

export interface Approach {
  km: number;
  /** minutes after the scan */
  minutes: number;
}

/** Closest point of the forecast track to home, if the track gets near it. */
export function approach(cell: StormFeature, origin: { lat: number; lon: number }, home: { lat: number; lon: number }): Approach | null {
  if (!cell.forecast.length) return null;
  const [hx, hy] = relative(origin, home.lon, home.lat);
  const points: [number, number][] = [[cell.x, cell.y], ...cell.forecast];
  let best: Approach | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((hx - ax) * dx + (hy - ay) * dy) / (dx * dx + dy * dy || 1)));
    const km = Math.hypot(ax + t * dx - hx, ay + t * dy - hy);
    if (!best || km < best.km) best = { km, minutes: (i + t) * 15 };
  }
  return best;
}

/** From this rank up, the weather service draws rotation as a mesocyclone. */
const MESO_RANK = 5;

export function rotationText(rank: number) {
  return rank < MESO_RANK ? 'Weak rotation' : `Rotation strength ${rank} of 25`;
}

/** A storm's rotation, hail and height, in words. Hail and rotation only get a line when there's some. */
export function detailLines(d: StormDetails): string[] {
  const lines: string[] = [];
  if (d.rank) lines.push(rotationText(d.rank));
  if (d.hailIn == null) lines.push('Too far from the radar to judge hail');
  else if (d.hailUnder) lines.push('Small hail possible');
  else if (d.hailIn > 0) lines.push(`Hail possible, up to ${d.hailIn} in`);
  lines.push(`Top ${d.topOver ? 'above' : 'about'} ${d.topFt.toLocaleString('en-US')} ft`);
  return lines;
}

type Feature = { type: 'Feature'; geometry: unknown; properties: Record<string, unknown> };
const fc = (features: Feature[]) => ({ type: 'FeatureCollection' as const, features });

function circle(origin: { lat: number; lon: number }, x: number, y: number, radiusKm: number) {
  const ring: [number, number][] = [];
  for (let a = 0; a <= 360; a += 15) ring.push(lonLat(origin, x + radiusKm * Math.sin(a * toRad), y + radiusKm * Math.cos(a * toRad)));
  return { type: 'Polygon', coordinates: [ring] };
}

export interface StormLayers {
  cells: ReturnType<typeof fc>;
  past: ReturnType<typeof fc>;
  forecast: ReturnType<typeof fc>;
  ticks: ReturnType<typeof fc>;
  tvs: ReturnType<typeof fc>;
  meso: ReturnType<typeof fc>;
}

export function stormLayers(tracks: StormProduct | undefined, tvs: StormProduct | undefined, meso: StormProduct | undefined): StormLayers {
  const out: StormLayers = { cells: fc([]), past: fc([]), forecast: fc([]), ticks: fc([]), tvs: fc([]), meso: fc([]) };
  if (tracks) {
    for (const cell of tracks.features) {
      const here = lonLat(tracks, cell.x, cell.y);
      out.cells.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: here }, properties: { id: cell.id } });
      if (cell.past.length) {
        const line = [...cell.past].reverse().map(([x, y]) => lonLat(tracks, x, y));
        out.past.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [...line, here] }, properties: {} });
      }
      if (cell.forecast.length) {
        const line = cell.forecast.map(([x, y]) => lonLat(tracks, x, y));
        out.forecast.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [here, ...line] }, properties: { id: cell.id } });
        line.forEach((p, i) =>
          out.ticks.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { minutes: (i + 1) * 15 } }),
        );
      }
    }
  }
  for (const product of [tvs, meso]) {
    if (!product) continue;
    for (const f of product.features) {
      if (f.kind === 'tvs' || f.kind === 'etvs') {
        out.tvs.features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: lonLat(product, f.x, f.y) },
          properties: { kind: f.kind, id: f.id ?? '' },
        });
      } else if (f.kind === 'meso' && f.radiusKm) {
        out.meso.features.push({
          type: 'Feature',
          geometry: circle(product, f.x, f.y, f.radiusKm),
          // the position tells one circle from another
          properties: { diameterKm: f.radiusKm * 2, at: `${f.x},${f.y}`, rank: f.rank ?? 0, spinKmh: f.spinKmh ?? 0 },
        });
      }
    }
  }
  return out;
}

/** The storm cell whose ID was tapped, for the popup. */
export function findCell(tracks: StormProduct | undefined, id: string) {
  return tracks?.features.find((c) => c.id === id) ?? null;
}

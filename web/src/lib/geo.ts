// Point-in-polygon for GeoJSON Polygon / MultiPolygon (ray casting, holes respected).

type Ring = number[][];
export type Geometry =
  | { type: 'Polygon'; coordinates: Ring[] }
  | { type: 'MultiPolygon'; coordinates: Ring[][] }
  | { type: 'GeometryCollection'; geometries: Geometry[] }
  | { type: string; coordinates?: unknown; geometries?: Geometry[] };

function inRing(lon: number, lat: number, ring: Ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lon: number, lat: number, rings: Ring[]) {
  if (!rings.length || !inRing(lon, lat, rings[0])) return false;
  return !rings.slice(1).some((hole) => inRing(lon, lat, hole));
}

export function contains(geometry: Geometry | null | undefined, lon: number, lat: number): boolean {
  if (!geometry) return false;
  switch (geometry.type) {
    case 'Polygon':
      return inPolygon(lon, lat, geometry.coordinates as Ring[]);
    case 'MultiPolygon':
      return (geometry.coordinates as Ring[][]).some((rings) => inPolygon(lon, lat, rings));
    case 'GeometryCollection':
      return (geometry.geometries ?? []).some((g) => contains(g, lon, lat));
    default:
      return false;
  }
}

// ── distances and bounds ───────────────────────────────────────────────────

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

function positions(geometry: Geometry | null | undefined): number[][] {
  if (!geometry) return [];
  if (geometry.type === 'GeometryCollection') return (geometry.geometries ?? []).flatMap(positions);
  const out: number[][] = [];
  const walk = (x: unknown) => {
    if (Array.isArray(x) && typeof x[0] === 'number') out.push(x as number[]);
    else if (Array.isArray(x)) x.forEach(walk);
  };
  walk((geometry as { coordinates?: unknown }).coordinates);
  return out;
}

/** Every ring or line in a geometry as a list of positions; a lone point is a list of one. */
function paths(geometry: Geometry | null | undefined): number[][][] {
  if (!geometry) return [];
  if (geometry.type === 'GeometryCollection') return (geometry.geometries ?? []).flatMap(paths);
  const out: number[][][] = [];
  const walk = (x: unknown) => {
    if (!Array.isArray(x) || !x.length) return;
    if (typeof x[0] === 'number') out.push([x as number[]]);
    else if (Array.isArray(x[0]) && typeof x[0][0] === 'number') out.push(x as number[][]);
    else x.forEach(walk);
  };
  walk((geometry as { coordinates?: unknown }).coordinates);
  return out;
}

const KM_PER_DEGREE = (Math.PI * EARTH_KM) / 180;

/** Kilometers from a point to the segment a–b, on a flat map centered on the point. Within a few hundred miles it's off by well under 1%. */
function segmentKm(lon: number, lat: number, a: number[], b: number[]) {
  const kx = KM_PER_DEGREE * Math.cos(rad(lat));
  const ax = (a[0] - lon) * kx;
  const ay = (a[1] - lat) * KM_PER_DEGREE;
  const dx = (b[0] - a[0]) * kx;
  const dy = (b[1] - a[1]) * KM_PER_DEGREE;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * 0 when the point is inside, otherwise the distance to the nearest edge. Edges, not
 * corners: an SPC watch is a long box with four corners, and a town 20 miles off its side
 * can be 100 miles from every corner.
 */
export function distanceToKm(geometry: Geometry | null | undefined, lon: number, lat: number) {
  if (contains(geometry, lon, lat)) return 0;
  let best = Infinity;
  for (const path of paths(geometry)) {
    if (path.length === 1) best = Math.min(best, distanceKm(lat, lon, path[0][1], path[0][0]));
    for (let i = 1; i < path.length; i++) best = Math.min(best, segmentKm(lon, lat, path[i - 1], path[i]));
  }
  return best;
}

export function bounds(geometry: Geometry | null | undefined): [[number, number], [number, number]] | null {
  const pts = positions(geometry);
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ];
}

/** Height of a radar beam's middle above the radar, in km, `km` away. The usual 4/3 earth radius allows for the air bending it down. */
export function beamHeightKm(km: number, elevation: number) {
  const r = (6371 * 4) / 3;
  return Math.sqrt(km * km + r * r + 2 * km * r * Math.sin((elevation * Math.PI) / 180)) - r;
}

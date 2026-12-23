// Turns a decoded scan into one WebGL triangle strip.
//
// For each run of consecutive gates with echoes along a radial, the strip walks
// outward: A0 B0 A1 B1 … where A is the radial's left edge and B its right edge at
// each gate boundary. With flat shading the provoking (last) vertex of a strip
// triangle sets its color, so gate j's two triangles take their level from A(j+1)
// and B(j+1). Runs are joined with degenerate (zero-area) triangles. That keeps a
// scan at about 18 bytes per gate with echo, small enough to hold a loop in memory.
import { PRODUCTS, RANGE_FOLDED, type Level3 } from './level3';

export interface Mesh {
  /** web mercator x, y in 0..1 */
  positions: Float32Array;
  /** data level per vertex (0–255), looked up in the color table */
  levels: Uint8Array;
  count: number;
}

const R = 6371;
const toRad = Math.PI / 180;

/**
 * @param minValue gates below this value are left out (they'd be drawn transparent
 *   anyway); for reflectivity that drops ground clutter and noise under 5 dBZ
 */
export function buildMesh(l3: Level3, minValue = -Infinity): Mesh {
  const velocity = PRODUCTS[l3.product].velocity;
  const drawable = new Uint8Array(256);
  for (let level = 2; level < 256; level++) drawable[level] = l3.lut[level] >= minValue ? 1 : 0;
  if (velocity) drawable[RANGE_FOLDED] = 1;
  const keep = (level: number) => drawable[level] === 1;

  // count vertices first so the arrays are allocated once
  let vertices = 0;
  for (let r = 0; r < l3.nradials; r++) {
    const row = r * l3.nbins;
    let j = 0;
    while (j < l3.nbins) {
      if (!keep(l3.levels[row + j])) {
        j++;
        continue;
      }
      const s = j;
      while (j < l3.nbins && keep(l3.levels[row + j])) j++;
      vertices += 2 * (j - s + 1) + 2; // the run, plus two degenerate joins
    }
  }

  const positions = new Float32Array(vertices * 2);
  const levels = new Uint8Array(vertices);
  let v = 0;
  const lon0 = (l3.lon + 180) / 360;
  const sinLat1 = Math.sin(l3.lat * toRad);
  const cosLat1 = Math.cos(l3.lat * toRad);
  // every radial shares the same distances, so work out their sines and cosines once
  const sinδ = new Float64Array(l3.nbins + 1);
  const cosδ = new Float64Array(l3.nbins + 1);
  for (let g = 0; g <= l3.nbins; g++) {
    const δ = (l3.firstGateKm + g * l3.gateKm) / R;
    sinδ[g] = Math.sin(δ);
    cosδ[g] = Math.cos(δ);
  }

  // great-circle destination, written straight into web mercator; `edge` counts gate edges from the first
  const push = (sinBearing: number, cosBearing: number, edge: number, level: number) => {
    const sinLat2 = sinLat1 * cosδ[edge] + cosLat1 * sinδ[edge] * cosBearing;
    const Δlon = Math.atan2(sinBearing * sinδ[edge] * cosLat1, cosδ[edge] - sinLat1 * sinLat2);
    positions[v * 2] = lon0 + Δlon / (2 * Math.PI);
    positions[v * 2 + 1] = 0.5 - Math.log((1 + sinLat2) / (1 - sinLat2)) / (4 * Math.PI);
    levels[v] = level;
    v++;
  };
  const repeatLast = () => {
    positions[v * 2] = positions[(v - 1) * 2];
    positions[v * 2 + 1] = positions[(v - 1) * 2 + 1];
    levels[v] = levels[v - 1];
    v++;
  };

  let firstRun = true;
  for (let r = 0; r < l3.nradials; r++) {
    const row = r * l3.nbins;
    const a = l3.startAz[r] * toRad;
    const b = (l3.startAz[r] + l3.widthAz[r]) * toRad;
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);
    const sinB = Math.sin(b);
    const cosB = Math.cos(b);
    let j = 0;
    while (j < l3.nbins) {
      if (!keep(l3.levels[row + j])) {
        j++;
        continue;
      }
      const s = j;
      while (j < l3.nbins && keep(l3.levels[row + j])) j++;
      if (!firstRun) {
        // join from the previous run: repeat its last vertex and this run's first,
        // which makes four zero-area triangles and keeps the strip's parity
        repeatLast();
        push(sinA, cosA, s, 0);
      }
      push(sinA, cosA, s, 0);
      push(sinB, cosB, s, 0);
      for (let g = s; g < j; g++) {
        const level = l3.levels[row + g];
        // neighbors with the same level become one longer quad (flat shading colors
        // it from the far end): about a quarter fewer vertices for velocity, a few
        // percent for reflectivity
        if (g + 1 < j && l3.levels[row + g + 1] === level) continue;
        push(sinA, cosA, g + 1, level);
        push(sinB, cosB, g + 1, level);
      }
      firstRun = false;
    }
  }
  return { positions: positions.subarray(0, v * 2), levels: levels.subarray(0, v), count: v };
}

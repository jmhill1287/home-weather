// NEXRAD Level 2 (Archive II) decoder, for the real-time chunks feed.
//
// A file or chunk is an optional 24-byte volume header ("AR2V0006.…") followed by
// records: a 4-byte signed length, then a bzip2 block. Each block holds 12-byte
// channel headers and messages; type 31 ("digital radar data generic format") is
// one radial, with pointers to data blocks: VOL (site), ELV, RAD, and one block per
// moment (REF, VEL, SW, ZDR, PHI, RHO, CFP). Layout from NWS ICD 2620002.
//
// Output sweeps use the same shape as Level 3 scans, so the mesh builder, color
// scales and tap-to-inspect work unchanged.
import type { Level3, ProductCode } from './level3';

export type Moment = 'REF' | 'VEL' | 'RHO' | 'ZDR';

/** Level 3 product codes with the same meaning, for palettes and labels */
export const MOMENT_PRODUCT: Record<Moment, ProductCode> = { REF: 153, VEL: 154, RHO: 161, ZDR: 159 };

const WANTED = new Set<string>(['REF', 'VEL', 'RHO', 'ZDR']);

interface MomentBlock {
  gates: number;
  firstKm: number;
  gateKm: number;
  scale: number;
  offset: number;
  /** raw values; 0 = below threshold, 1 = range folded */
  data: Uint8Array | Uint16Array;
}

export interface Radial {
  az: number;
  width: number;
  elevNum: number;
  elevAngle: number;
  /** 0 start of tilt, 1 middle, 2 end of tilt, 3 start of volume, 4 end of volume */
  status: number;
  time: number;
  lat: number;
  lon: number;
  moments: Map<string, MomentBlock>;
}

/** All type-31 radials in a Level 2 file or chunk, in order. */
export function readRadials(input: Uint8Array, bunzip2: (data: Uint8Array) => Uint8Array): Radial[] {
  const out: Radial[] = [];
  let p = input[0] === 0x41 && input[1] === 0x52 && input[2] === 0x32 && input[3] === 0x56 ? 24 : 0; // "AR2V"
  const head = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let lat = NaN;
  let lon = NaN;
  while (p + 4 <= input.byteLength) {
    const n = head.getInt32(p);
    const size = Math.abs(n);
    if (!size || p + 4 + size > input.byteLength) break;
    const raw = bunzip2(input.subarray(p + 4, p + 4 + size));
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let q = 0;
    while (q + 28 <= raw.byteLength) {
      const halfwords = v.getUint16(q + 12);
      const type = v.getUint8(q + 15);
      if (type !== 31) {
        q += 2432; // other messages occupy fixed-size frames
        continue;
      }
      const m = q + 28;
      const time = (v.getUint16(m + 8) - 1) * 86_400_000 + v.getUint32(m + 4);
      const radial: Radial = {
        az: v.getFloat32(m + 12),
        width: v.getUint8(m + 20) === 1 ? 0.5 : 1,
        status: v.getUint8(m + 21),
        elevNum: v.getUint8(m + 22),
        elevAngle: v.getFloat32(m + 24),
        time,
        lat,
        lon,
        moments: new Map(),
      };
      const blocks = v.getUint16(m + 30);
      for (let b = 0; b < blocks; b++) {
        const at = m + v.getUint32(m + 32 + b * 4);
        const kind = String.fromCharCode(v.getUint8(at));
        const name = String.fromCharCode(v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
        if (kind === 'R' && name === 'VOL') {
          lat = v.getFloat32(at + 8);
          lon = v.getFloat32(at + 12);
          radial.lat = lat;
          radial.lon = lon;
        } else if (kind === 'D' && WANTED.has(name)) {
          const gates = v.getUint16(at + 8);
          const wordSize = v.getUint8(at + 19);
          const start = raw.byteOffset + at + 28;
          // copy out, since the decompressed record is dropped after this loop
          const data =
            wordSize === 16
              ? Uint16Array.from({ length: gates }, (_, i) => v.getUint16(at + 28 + i * 2))
              : new Uint8Array(raw.buffer.slice(start, start + gates));
          radial.moments.set(name, {
            gates,
            firstKm: (v.getInt16(at + 10) - v.getUint16(at + 12) / 2) / 1000,
            gateKm: v.getUint16(at + 12) / 1000,
            scale: v.getFloat32(at + 20),
            offset: v.getFloat32(at + 24),
            data,
          });
        }
      }
      out.push(radial);
      q += 12 + halfwords * 2;
    }
    p += 4 + size;
    if (n < 0) break;
  }
  return out;
}

// 16-bit moments (ZDR) are squeezed into 254 levels over this range for drawing
const QUANTIZE: Record<string, [number, number]> = { ZDR: [-8, 8] };

/**
 * Each radial's edges. Radials come about half a degree apart, not exactly, so each one
 * stretches or shrinks to meet its neighbors halfway; otherwise hairline gaps show between
 * them. Where one is missing altogether, the gap stays.
 */
export function radialEdges(radials: { az: number; width: number }[]) {
  const start = new Float32Array(radials.length);
  const width = new Float32Array(radials.length);
  const order = radials.map((_, i) => i).sort((a, b) => radials[a].az - radials[b].az);
  /** from the middle of one radial to its edge with the next */
  const half = order.map((i, k) => {
    const next = radials[order[(k + 1) % order.length]];
    const apart = (next.az - radials[i].az + 360) % 360;
    const usual = (radials[i].width + next.width) / 2;
    return order.length > 1 && apart < usual * 1.5 ? [apart / 2, apart / 2] : [radials[i].width / 2, next.width / 2];
  });
  order.forEach((i, k) => {
    const before = half[(k + order.length - 1) % order.length][1];
    start[i] = (radials[i].az - before + 360) % 360;
    width[i] = before + half[k][0];
  });
  return { start, width };
}

/** Build a drawable sweep for one moment from one tilt's radials. */
export function buildSweep(radials: Radial[], moment: Moment): Level3 | null {
  const withMoment = radials.filter((r) => r.moments.has(moment));
  if (!withMoment.length) return null;
  const first = withMoment[0].moments.get(moment)!;
  const nbins = Math.max(...withMoment.map((r) => r.moments.get(moment)!.gates));
  const nradials = withMoment.length;
  const levels = new Uint8Array(nradials * nbins);
  const { start: startAz, width: widthAz } = radialEdges(withMoment);
  const lut = new Float32Array(256).fill(NaN);
  const q = QUANTIZE[moment];
  if (q) {
    const step = (q[1] - q[0]) / 253;
    for (let i = 2; i < 256; i++) lut[i] = q[0] + (i - 2) * step;
  } else {
    for (let i = 2; i < 256; i++) lut[i] = (i - first.offset) / first.scale;
  }

  withMoment.forEach((r, i) => {
    const block = r.moments.get(moment)!;
    const row = i * nbins;
    if (q) {
      const step = (q[1] - q[0]) / 253;
      for (let g = 0; g < block.gates; g++) {
        const raw = block.data[g];
        if (raw < 2) {
          levels[row + g] = raw;
          continue;
        }
        const value = (raw - block.offset) / block.scale;
        levels[row + g] = Math.max(2, Math.min(255, Math.round((value - q[0]) / step) + 2));
      }
    } else {
      levels.set(block.data as Uint8Array, row);
    }
  });

  const angles = withMoment.map((r) => r.elevAngle).sort((a, b) => a - b);
  return {
    product: MOMENT_PRODUCT[moment],
    lat: withMoment[0].lat,
    lon: withMoment[0].lon,
    heightFt: 0,
    vcp: 0,
    time: new Date(withMoment[0].time),
    elevation: Math.round(angles[Math.floor(angles.length / 2)] * 10) / 10,
    firstGateKm: first.firstKm,
    nbins,
    gateKm: first.gateKm,
    nradials,
    startAz,
    widthAz,
    levels,
    lut,
  };
}

/** Group radials into tilts (by elevation number), in the order they were scanned. */
export function splitTilts(radials: Radial[]) {
  const tilts: { elevNum: number; radials: Radial[]; complete: boolean }[] = [];
  for (const r of radials) {
    let tilt = tilts[tilts.length - 1];
    if (!tilt || tilt.elevNum !== r.elevNum || r.status === 0 || r.status === 3) {
      tilt = { elevNum: r.elevNum, radials: [], complete: false };
      tilts.push(tilt);
    }
    tilt.radials.push(r);
    if (r.status === 2 || r.status === 4) tilt.complete = true;
  }
  // a tilt that covers the full circle counts as complete even if its end marker is in a later chunk
  for (const t of tilts) {
    if (!t.complete && t.radials.reduce((sum, r) => sum + r.width, 0) >= 358) t.complete = true;
  }
  return tilts;
}

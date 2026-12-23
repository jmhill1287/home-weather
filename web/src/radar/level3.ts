// NEXRAD Level 3 decoder.
//   Digital radial products (packet 16): super-resolution reflectivity (153) and
//   velocity (154), the older digital 94 / 99, and dual-pol differential
//   reflectivity (159), correlation coefficient (161) and specific differential
//   phase (163).
//   Storm products: storm tracks (58), mesocyclone detections (141), and tornado vortex
//   signatures, from the table of storms that comes with composite reflectivity (37).
//   Storm relative velocity (56): only the storm motion in its header (see relative.ts).
//
// Layout (NWS ICD 2620001): optional WMO header lines, an 18-byte message header,
// a 102-byte product description block, then the symbology block, which is
// bzip2-compressed for the radial products. Ported in spirit from AtticRadar's
// MetPy-derived parser, trimmed to what the radar screen draws (see README.md, "Credits").
//
// Pure functions only, so the same code runs in the worker and in tests under Node.
import type { TimedMotion } from './relative';

export const PRODUCTS = {
  153: { name: 'Reflectivity', units: 'dBZ', maxRangeKm: 460, velocity: false, generic: false },
  154: { name: 'Velocity', units: 'm/s', maxRangeKm: 300, velocity: true, generic: false },
  94: { name: 'Reflectivity', units: 'dBZ', maxRangeKm: 460, velocity: false, generic: false },
  99: { name: 'Velocity', units: 'm/s', maxRangeKm: 300, velocity: true, generic: false },
  // dual-pol: values are (level − offset) / scale, with scale and offset stored as floats
  159: { name: 'Differential reflectivity', units: 'dB', maxRangeKm: 300, velocity: false, generic: true },
  161: { name: 'Correlation coefficient', units: '', maxRangeKm: 300, velocity: false, generic: true },
  163: { name: 'Specific differential phase', units: '°/km', maxRangeKm: 300, velocity: false, generic: true },
} as const;

export type ProductCode = keyof typeof PRODUCTS;

export interface Level3 {
  product: ProductCode;
  lat: number;
  lon: number;
  heightFt: number;
  vcp: number;
  /** start of the volume scan this product came from */
  time: Date;
  elevation: number;
  /** distance from the radar to the near edge of the first gate */
  firstGateKm: number;
  nbins: number;
  gateKm: number;
  nradials: number;
  /** radial start azimuth and width, degrees */
  startAz: Float32Array;
  widthAz: Float32Array;
  /** raw data levels, nradials × nbins; 0 = below threshold, 1 = range folded (velocity) */
  levels: Uint8Array;
  /** level → physical value (dBZ or m/s); NaN where the level carries no value */
  lut: Float32Array;
}

export const RANGE_FOLDED = 1;

function messageStart(bytes: Uint8Array) {
  // "SDUS54 KOUN 051559\r\r\nN0BTLX\r\r\n" precedes the message in NOAAPORT/S3 files
  if (bytes[0] === 0x53 /* S */ || bytes[0] === 0x4e /* N */) {
    let crlf = 0;
    for (let i = 0; i < Math.min(bytes.length - 2, 200); i++) {
      if (bytes[i] === 0x0d && bytes[i + 1] === 0x0d && bytes[i + 2] === 0x0a) {
        crlf++;
        if (crlf === 2) return i + 3;
        i += 2;
      }
    }
  }
  return 0;
}

export function parseLevel3(input: Uint8Array, decompress: (data: Uint8Array) => Uint8Array): Level3 {
  const start = messageStart(input);
  const view = new DataView(input.buffer, input.byteOffset + start, input.byteLength - start);
  // ICD halfword numbers are 1-based from the start of the message header
  const hw = (n: number) => view.getInt16((n - 1) * 2);
  const uhw = (n: number) => view.getUint16((n - 1) * 2);
  const word = (n: number) => view.getInt32((n - 1) * 2);

  const product = hw(16) as ProductCode;
  if (!(product in PRODUCTS)) throw new Error(`Unsupported Level 3 product ${product}`);
  if (hw(10) !== -1) throw new Error('Not a Level 3 product (missing block divider)');

  const volDate = uhw(21); // days since 1969-12-31
  const volSeconds = view.getUint32((22 - 1) * 2);
  const time = new Date((volDate - 1) * 86_400_000 + volSeconds * 1000);

  const minValue = hw(31) * 0.1;
  const increment = hw(32) * 0.1;
  const numLevels = uhw(33);
  const compressed = hw(51) === 1;
  const symbologyOffset = word(55) * 2;

  let sym: DataView;
  if (compressed) {
    const packed = new Uint8Array(view.buffer, view.byteOffset + 120, view.byteLength - 120);
    const raw = decompress(packed);
    sym = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    sym = new DataView(view.buffer, view.byteOffset + symbologyOffset, view.byteLength - symbologyOffset);
  }

  // symbology block: divider, id, length(4), layers; layer: divider, length(4); then the packet
  if (sym.getInt16(0) !== -1 || sym.getInt16(2) !== 1) throw new Error('Unexpected symbology block');
  let p = 16;
  const packetCode = sym.getUint16(p);
  if (packetCode !== 16) throw new Error(`Unsupported packet ${packetCode}`);
  const firstBin = sym.getInt16(p + 2);
  const nbins = sym.getInt16(p + 4);
  const nradials = sym.getInt16(p + 12);
  p += 14;

  const startAz = new Float32Array(nradials);
  const widthAz = new Float32Array(nradials);
  const levels = new Uint8Array(nradials * nbins);
  const bytes = new Uint8Array(sym.buffer, sym.byteOffset, sym.byteLength);
  for (let r = 0; r < nradials; r++) {
    const n = sym.getUint16(p);
    startAz[r] = sym.getInt16(p + 2) * 0.1;
    widthAz[r] = sym.getInt16(p + 4) * 0.1;
    levels.set(bytes.subarray(p + 6, p + 6 + Math.min(n, nbins)), r * nbins);
    p += 6 + n + (n % 2);
  }

  const spec = PRODUCTS[product];
  const lut = new Float32Array(256).fill(NaN);
  if (spec.generic) {
    // halfwords 31–38: scale (float), offset (float), spare, max level, leading and trailing flag counts
    const scale = view.getFloat32((31 - 1) * 2);
    const offset = view.getFloat32((33 - 1) * 2);
    const maxLevel = Math.min(255, uhw(36));
    const leading = hw(37);
    const trailing = hw(38);
    for (let i = leading; i <= maxLevel - trailing; i++) lut[i] = (i - offset) / scale;
  } else {
    for (let i = 0; i < Math.min(numLevels, 254); i++) lut[i + 2] = minValue + i * increment;
  }
  return {
    product,
    lat: word(11) / 1000,
    lon: word(13) / 1000,
    heightFt: hw(15),
    vcp: hw(18),
    time,
    elevation: hw(30) * 0.1,
    firstGateKm: firstBin * (spec.maxRangeKm / nbins),
    nbins,
    gateKm: spec.maxRangeKm / nbins,
    nradials,
    startAz,
    widthAz,
    levels,
    lut,
  };
}

/** Value at a map point, for tap-to-inspect. Returns null outside the scan or where there's no echo. */
export function valueAt(l3: Level3, lon: number, lat: number): { value: number | null; rangeFolded: boolean } | null {
  const R = 6371;
  const toRad = Math.PI / 180;
  const φ1 = l3.lat * toRad;
  const φ2 = lat * toRad;
  const Δλ = (lon - l3.lon) * toRad;
  const a = Math.sin((φ2 - φ1) / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(a));
  const az =
    ((Math.atan2(Math.sin(Δλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)) / toRad) +
      360) %
    360;
  const gate = Math.floor((km - l3.firstGateKm) / l3.gateKm);
  if (gate < 0 || gate >= l3.nbins) return null;
  for (let r = 0; r < l3.nradials; r++) {
    const off = (az - l3.startAz[r] + 360) % 360;
    if (off < l3.widthAz[r]) {
      const level = l3.levels[r * l3.nbins + gate];
      if (level === RANGE_FOLDED && PRODUCTS[l3.product].velocity) return { value: null, rangeFolded: true };
      const value = l3.lut[level];
      return Number.isNaN(value) ? null : { value, rangeFolded: false };
    }
  }
  return null;
}

// ── storm products: tracks (58), tornado vortex signatures (37), mesocyclones (141) ──

/** Positions are km east (x) and north (y) of the radar. */
export interface StormFeature {
  kind: 'cell' | 'tvs' | 'etvs' | 'meso';
  id: string | null;
  x: number;
  y: number;
  radiusKm: number | null;
  /** earlier positions, most recent first, about one per volume scan */
  past: [number, number][];
  /** forecast positions every 15 minutes */
  forecast: [number, number][];
}

export interface StormProduct {
  product: 58 | 37 | 141;
  lat: number;
  lon: number;
  time: Date;
  features: StormFeature[];
}

const QUARTER_KM = 0.25;

export function parseStormProduct(input: Uint8Array): StormProduct {
  const start = messageStart(input);
  const view = new DataView(input.buffer, input.byteOffset + start, input.byteLength - start);
  const hw = (n: number) => view.getInt16((n - 1) * 2);
  const uhw = (n: number) => view.getUint16((n - 1) * 2);
  const word = (n: number) => view.getInt32((n - 1) * 2);
  const product = hw(16);
  if (product !== 58 && product !== 37 && product !== 141) throw new Error(`Not a storm product: ${product}`);
  const time = new Date((uhw(21) - 1) * 86_400_000 + view.getUint32((22 - 1) * 2) * 1000);
  const result: StormProduct = { product, lat: word(11) / 1000, lon: word(13) / 1000, time, features: [] };
  if (product === 37) {
    result.features = signatures(view, word(57) * 2);
    return result;
  }

  const symOffset = word(55) * 2;
  // no symbology block means nothing was detected
  if (!symOffset || symOffset >= view.byteLength) return result;
  const sym = new DataView(view.buffer, view.byteOffset + symOffset, view.byteLength - symOffset);
  if (sym.getInt16(0) !== -1 || sym.getInt16(2) !== 1) return result;

  const features = result.features;
  let current: StormFeature | null = null;
  const pos = (p: number): [number, number] => [sym.getInt16(p) * QUARTER_KM, sym.getInt16(p + 2) * QUARTER_KM];
  const add = (f: Omit<StormFeature, 'past' | 'forecast'>) => {
    const feature: StormFeature = { ...f, past: [], forecast: [] };
    features.push(feature);
    current = feature;
    return feature;
  };

  const layers = sym.getInt16(8);
  let p = 10;
  for (let layer = 0; layer < layers; layer++) {
    const length = sym.getInt32(p + 2);
    p += 6;
    const end = p + length;
    while (p + 4 <= end) {
      const code = sym.getUint16(p);
      const len = sym.getUint16(p + 2);
      const body = p + 4;
      if (code === 15) {
        // storm ID: on its own in storm tracks; labels the preceding point elsewhere
        for (let r = body; r + 6 <= body + len; r += 6) {
          const id = String.fromCharCode(sym.getUint8(r + 4), sym.getUint8(r + 5)).trim();
          const last = features[features.length - 1];
          if (product === 58) add({ kind: 'cell', id, x: pos(r)[0], y: pos(r)[1], radiusKm: null });
          else if (last && !last.id) last.id = id;
        }
      } else if (code === 20) {
        for (let r = body; r + 8 <= body + len; r += 8) {
          const type = sym.getUint16(r + 4);
          const attr = sym.getUint16(r + 6);
          const kind = type === 5 || type === 7 ? 'tvs' : type === 6 || type === 8 ? 'etvs' : 'meso';
          add({ kind, id: null, x: pos(r)[0], y: pos(r)[1], radiusKm: kind === 'meso' ? attr * QUARTER_KM : null });
        }
      } else if ((code === 23 || code === 24) && current) {
        // past (23) or forecast (24) track: positions are the special-symbol sub-packets
        const target: [number, number][] = code === 23 ? (current as StormFeature).past : (current as StormFeature).forecast;
        let q = body;
        while (q + 4 <= body + len) {
          const subCode = sym.getUint16(q);
          const subLen = sym.getUint16(q + 2);
          if (subCode === 2 && subLen >= 4) target.push(pos(q + 4));
          q += 4 + subLen;
        }
      }
      p = body + len;
    }
    p = end;
  }
  return result;
}

/**
 * Storms with a tornado vortex signature, from the storm attribute table: rows like
 * "    W7  284/ 40 TVS     7 …" (ID, azimuth and nautical miles, then TVS, ETVS or NONE).
 * The archive stopped carrying the signatures' own product (61) in May 2022. This table
 * flags the same storms, but gives the middle of the storm rather than the rotation itself.
 */
function signatures(view: DataView, offset: number): StormFeature[] {
  // no table means no storms
  if (!offset || offset >= view.byteLength) return [];
  if (view.getInt16(offset) !== -1 || view.getInt16(offset + 2) !== 2) throw new Error('Unexpected storm table');
  const features: StormFeature[] = [];
  const pages = view.getInt16(offset + 8);
  let p = offset + 10;
  for (let page = 0; page < pages; page++) {
    const end = p + 4 + view.getUint16(p + 2);
    p += 4;
    while (p + 4 <= end) {
      const next = p + 4 + view.getUint16(p + 2);
      // packet 8 is a line of text: color, position, then the characters
      if (view.getUint16(p) === 8) {
        let line = '';
        for (let i = p + 10; i < next; i++) line += String.fromCharCode(view.getUint8(i));
        const row = /^ *([A-Z]\d) +(\d+)\/ *(\d+) +(E?TVS)\b/.exec(line);
        if (row) {
          const az = (Number(row[2]) * Math.PI) / 180;
          const km = Number(row[3]) * 1.852;
          features.push({
            kind: row[4] === 'TVS' ? 'tvs' : 'etvs',
            id: row[1],
            x: km * Math.sin(az),
            y: km * Math.cos(az),
            radiusKm: null,
            past: [],
            forecast: [],
          });
        }
      }
      p = next;
    }
    p = end;
  }
  return features;
}

// ── storm motion, from the header of the radar's storm relative velocity (56) ──

export function parseMeanMotion(input: Uint8Array): TimedMotion {
  const start = messageStart(input);
  const view = new DataView(input.buffer, input.byteOffset + start, input.byteLength - start);
  const uhw = (n: number) => view.getUint16((n - 1) * 2);
  const product = uhw(16);
  if (product !== 56) throw new Error(`Not a storm relative velocity product: ${product}`);
  const time = new Date((uhw(21) - 1) * 86_400_000 + view.getUint32((22 - 1) * 2) * 1000);
  // tenths of a knot, and tenths of a degree the storms are moving FROM; zero speed when none are tracked
  const knots = uhw(51) / 10;
  const from = uhw(52) / 10;
  return { time, motion: knots > 0 ? { bearing: (from + 180) % 360, kmh: knots * 1.852 } : null };
}

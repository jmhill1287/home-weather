// NEXRAD Level 3 decoder.
//   Digital radial products (packet 16): super-resolution reflectivity (153) and
//   velocity (154), the older digital 94 / 99, and dual-pol differential
//   reflectivity (159), correlation coefficient (161) and specific differential
//   phase (163).
//   Storm products: storm tracks (58), mesocyclone detections (141), and the table of
//   storms that comes with composite reflectivity (37), for tornado vortex signatures and
//   each storm's hail, height and rotation.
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

// ── storm products: tracks (58), the table of storms (37), mesocyclones (141) ──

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
  /** mesocyclones: strength rank, 1 (weak) to 25, and the fastest rotation */
  rank?: number;
  spinKmh?: number;
}

/** What the table of storms says about one of them. */
export interface StormDetails {
  /** the largest hail expected, in inches (0 for none), or null past the 124 nautical miles the radar can judge it */
  hailIn: number | null;
  /** the radar only says the hail is smaller than hailIn */
  hailUnder: boolean;
  topFt: number;
  /** the storm goes higher than the radar's top tilt could see */
  topOver: boolean;
  /** rotation strength rank, 1 (weak) to 25, or null for none */
  rank: number | null;
}

export interface StormProduct {
  product: 58 | 37 | 141;
  lat: number;
  lon: number;
  time: Date;
  features: StormFeature[];
  /** by storm ID; only the table of storms (37) has these */
  details?: Map<string, StormDetails>;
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
    return { ...result, ...stormTable(textPages(view, word(57) * 2)) };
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
      } else if (code === 8 && product === 141 && current) {
        // the number that names the circle just drawn: color, position, then the characters
        (current as StormFeature).id ??= text(sym, body + 6, body + len).trim();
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
  if (product === 141) {
    const strengths = rotationTable(textPages(view, word(57) * 2));
    for (const f of features) Object.assign(f, f.id ? strengths.get(f.id) : undefined);
  }
  return result;
}

function text(view: DataView, from: number, to: number) {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(view.getUint8(i));
  return s;
}

/** The lines of the table that comes with a storm product, page by page. */
function textPages(view: DataView, offset: number): string[][] {
  // no table means no storms
  if (!offset || offset >= view.byteLength) return [];
  if (view.getInt16(offset) !== -1 || view.getInt16(offset + 2) !== 2) throw new Error('Unexpected storm table');
  const pages: string[][] = [];
  let p = offset + 10;
  for (let page = 0; page < view.getInt16(offset + 8); page++) {
    const lines: string[] = [];
    const end = p + 4 + view.getUint16(p + 2);
    p += 4;
    while (p + 4 <= end) {
      const next = p + 4 + view.getUint16(p + 2);
      // packet 8 is a line of text: color, position, then the characters
      if (view.getUint16(p) === 8) lines.push(text(view, p + 10, next));
      p = next;
    }
    pages.push(lines);
    p = end;
  }
  return pages;
}

/**
 * Storms with a tornado vortex signature, and every storm's details, from rows like
 * "    W7  284/ 40 TVS     7   50/ 70/ 1.00    15  61 22.4  22.4  230/ 33": ID, azimuth and
 * nautical miles, signature, rotation rank, chance of severe hail and of any hail and its size,
 * water, strongest echo and its height, top (thousands of feet), motion.
 * The archive stopped carrying the signatures' own product (61) in May 2022. This table
 * flags the same storms, but gives the middle of the storm rather than the rotation itself.
 */
function stormTable(pages: string[][]): Pick<StormProduct, 'features' | 'details'> {
  const features: StormFeature[] = [];
  const details = new Map<string, StormDetails>();
  for (const line of pages.flat()) {
    const row = /^ *([A-Z]\d) +(\d+)\/ *(\d+) +(NONE|E?TVS)\b(.*)/.exec(line);
    if (!row) continue;
    const [, id, az, nmi, signature, rest] = row;
    if (signature !== 'NONE') {
      const θ = (Number(az) * Math.PI) / 180;
      const km = Number(nmi) * 1.852;
      const kind = signature === 'TVS' ? 'tvs' : 'etvs';
      features.push({ kind, id, x: km * Math.sin(θ), y: km * Math.cos(θ), radiusKm: null, past: [], forecast: [] });
    }
    // read apart from the signature, so a surprise in these columns can't hide one
    const more = /^ +(NONE|\d+) +(?:UNKNOWN|\d+\/ *\d+\/ *(<?) *(\d*\.\d+)) +\d+ +\d+ +[<>]? *\d+\.\d +([<>]?) *(\d+\.\d)\b/.exec(rest);
    if (!more) continue;
    details.set(id, {
      rank: more[1] === 'NONE' ? null : Number(more[1]),
      hailUnder: more[2] === '<',
      hailIn: more[3] ? Number(more[3]) : null,
      topOver: more[4] === '>',
      topFt: Math.round(Number(more[5]) * 1000),
    });
  }
  return { features, details };
}

/**
 * Each mesocyclone's strength, by its number. The table runs across the page, in cells of 10
 * characters after a 10-character label:
 *   " CIR STMID 526    W6 921    K2", " SR   LLRV  10L   63   8    44", " HGT  MXRV   4    63  14    44"
 */
function rotationTable(pages: string[][]) {
  const found = new Map<string, { rank?: number; spinKmh?: number }>();
  for (const lines of pages) {
    let here: { rank?: number; spinKmh?: number }[] = [];
    for (const line of lines) {
      const label = line.slice(0, 10).trim();
      const cells = line.slice(10).match(/.{1,10}/g) ?? [];
      if (label === 'CIR STMID') {
        here = cells.map((cell) => {
          const strength = {};
          const id = cell.slice(0, 5).trim();
          if (id) found.set(id, strength);
          return strength;
        });
      } else if (label === 'SR   LLRV') {
        cells.forEach((cell, i) => here[i] && Number.parseInt(cell) && (here[i].rank = Number.parseInt(cell)));
      } else if (label === 'HGT  MXRV') {
        cells.forEach((cell, i) => {
          const knots = Number(/(\d+) *$/.exec(cell)?.[1]);
          if (here[i] && knots) here[i].spinKmh = knots * 1.852;
        });
      }
    }
  }
  return found;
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

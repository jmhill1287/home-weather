// Finding and loading radar scans.
//   Single site: NEXRAD Level 3 files in the public unidata-nexrad-level3 S3 bucket.
//   Mosaic: Iowa State's national composite tiles (current plus 5-minute history).
import { parseMeanMotion, parseStormProduct, type Level3, type StormProduct } from './level3';
import type { Mesh } from './mesh';
import type { Moment } from './level2';
import type { WorkerRequest } from './radar.worker';
import type { MeanMotion, TimedMotion } from './relative';

const S3 = 'https://unidata-nexrad-level3.s3.amazonaws.com';

/** Level 3 product letter: B reflectivity, G velocity, C correlation coefficient, X differential reflectivity, K specific differential phase */
export type ProductLetter = 'B' | 'G' | 'C' | 'X' | 'K';

/** Archive prefix for a product at a tilt (0 = lowest), e.g. N0B, N1G */
export function productCode(letter: ProductLetter, tilt: number) {
  return `N${tilt}${letter}`;
}

export interface ScanRef {
  key: string;
  url: string;
  time: Date;
}

function day(d: Date) {
  return `${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, '0')}_${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Most recent files for a site and product code (N0B, N1G, NST, …), oldest first. */
export async function listScans(site: string, product: string, count: number): Promise<ScanRef[]> {
  const id = site.length === 4 ? site.slice(1) : site; // the bucket uses 3-letter ids: KTLX → TLX
  const keys: string[] = [];
  const now = new Date();
  for (const d of [now, new Date(now.getTime() - 86_400_000)]) {
    let response: Response;
    try {
      response = await fetch(`${S3}/?prefix=${id}_${product}_${day(d)}`, { cache: 'no-store' });
    } catch {
      throw new Error('Could not reach the radar archive');
    }
    if (!response.ok) throw new Error(`Radar archive returned ${response.status}`);
    const xml = await response.text();
    const found = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
    keys.unshift(...found);
    if (keys.length >= count) break;
  }
  return keys.slice(-count).map((key) => {
    const [, , y, mo, dd, h, mi, s] = key.split('_').map(Number);
    return { key, url: `${S3}/${key}`, time: new Date(Date.UTC(y, mo - 1, dd, h, mi, s)) };
  });
}

/** Which of the four lowest tilts the radar is producing for a product, e.g. [0, 1, 2, 3]. */
export async function availableTilts(site: string, letter: ProductLetter): Promise<number[]> {
  const id = site.length === 4 ? site.slice(1) : site;
  const now = new Date();
  const hasFiles = async (tilt: number) => {
    for (const d of [now, new Date(now.getTime() - 86_400_000)]) {
      const response = await fetch(`${S3}/?prefix=${id}_${productCode(letter, tilt)}_${day(d)}&max-keys=1`, {
        cache: 'no-store',
      });
      if (response.ok && (await response.text()).includes('<Key>')) return true;
    }
    return false;
  };
  const found = await Promise.all([0, 1, 2, 3].map(hasFiles));
  return [0, 1, 2, 3].filter((t) => found[t]);
}

// ── storm products (small, parsed on the main thread) ─────────────────────

const stormCache = new Map<string, Promise<StormProduct>>();

export function loadStorm(ref: ScanRef): Promise<StormProduct> {
  const hit = stormCache.get(ref.key);
  if (hit) return hit;
  const promise = fetch(ref.url)
    .then((r) => {
      if (!r.ok) throw new Error(`Storm product returned ${r.status}`);
      return r.arrayBuffer();
    })
    .then((buf) => parseStormProduct(new Uint8Array(buf)));
  promise.catch(() => stormCache.delete(ref.key));
  stormCache.set(ref.key, promise);
  while (stormCache.size > 60) stormCache.delete(stormCache.keys().next().value!);
  return promise;
}

// ── storm motion, for storm relative velocity ─────────────────────────────

const motionCache = new Map<string, Promise<TimedMotion>>();

function loadMotion(ref: ScanRef): Promise<TimedMotion> {
  const hit = motionCache.get(ref.key);
  if (hit) return hit;
  const promise = fetch(ref.url)
    .then((r) => {
      if (!r.ok) throw new Error(`Storm motion returned ${r.status}`);
      return r.arrayBuffer();
    })
    .then((buf) => parseMeanMotion(new Uint8Array(buf)));
  promise.catch(() => motionCache.delete(ref.key));
  motionCache.set(ref.key, promise);
  while (motionCache.size > 40) motionCache.delete(motionCache.keys().next().value!);
  return promise;
}

/** Average storm motion for a radar's last `count` volume scans, oldest first. */
export async function loadMotions(site: string, count: number): Promise<TimedMotion[]> {
  const refs = await listScans(site, 'N0S', count);
  const results = await Promise.allSettled(refs.map(loadMotion));
  const loaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (refs.length && !loaded.length) throw new Error('Could not load storm motion');
  return loaded;
}

// ── decoding in the worker, with a small cache ───────────────────────────

export interface Scan {
  key: string;
  l3: Level3;
  mesh: Mesh;
}

type WorkerReply =
  | { id: number; ok: true; key: string; l3: Level3; mesh: Mesh }
  | { id: number; ok: true; empty: true }
  | { id: number; ok: true; same: true; key: string }
  | { id: number; ok: false; error: string };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: WorkerReply) => void; reject: (e: Error) => void }>();
const cache = new Map<string, Promise<Scan>>();
const CACHE_SIZE = 24;

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./radar.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data);
      else p.reject(new Error(e.data.error));
    };
  }
  return worker;
}

function ask(request: DistributiveOmit<WorkerRequest, 'id'>): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...request, id } as WorkerRequest);
  });
}
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export function loadScan(ref: ScanRef): Promise<Scan> {
  const hit = cache.get(ref.key);
  if (hit) return hit;
  const promise = ask({ kind: 'scan', url: ref.url }).then((r) => {
    if (!('l3' in r)) throw new Error('Radar file could not be decoded');
    return { key: ref.key, l3: r.l3, mesh: r.mesh };
  });
  promise.catch(() => cache.delete(ref.key));
  cache.set(ref.key, promise);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return promise;
}

/** A velocity scan with the storms' motion taken out. */
export function loadRelative(scan: Scan, motion: MeanMotion): Promise<Scan> {
  const key = relativeKey(scan, motion);
  const hit = cache.get(key);
  if (hit) return hit;
  const promise = ask({ kind: 'relative', key, l3: scan.l3, motion }).then((r) => {
    if (!('l3' in r)) throw new Error('Storm relative velocity could not be computed');
    return { key, l3: r.l3, mesh: r.mesh };
  });
  promise.catch(() => cache.delete(key));
  cache.set(key, promise);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return promise;
}

export function relativeKey(scan: Scan, motion: MeanMotion) {
  return `${scan.key}@${motion.bearing.toFixed(1)}/${motion.kmh.toFixed(1)}`;
}

// ── live lowest tilt from the Level 2 chunks feed ─────────────────────────

// Not velocity: Level 2 velocity is raw, so winds past the radar's limit (often about 60 mph)
// wrap around and read as blowing the other way. Level 3 velocity has been corrected for that,
// and comes only a minute or so later.
const LIVE_MOMENT: Partial<Record<ProductLetter, Moment>> = { B: 'REF', C: 'RHO', X: 'ZDR' };
const lastLive = new Map<string, Scan>();

export function hasLive(letter: ProductLetter) {
  return letter in LIVE_MOMENT;
}

/** The newest lowest-tilt sweep for a site and product, or null if the feed has nothing. */
export async function loadLive(site: string, letter: ProductLetter): Promise<Scan | null> {
  const moment = LIVE_MOMENT[letter];
  if (!moment) return null;
  const slot = `${site}:${moment}`;
  const reply = await ask({ kind: 'live', site, moment });
  if ('empty' in reply) return null;
  if ('same' in reply) return lastLive.get(slot) ?? null;
  if (!('l3' in reply)) return null;
  const scan = { key: reply.key, l3: reply.l3, mesh: reply.mesh };
  lastLive.set(slot, scan);
  return scan;
}

// ── national mosaic ───────────────────────────────────────────────────────

export const MOSAIC_MINUTES = [30, 25, 20, 15, 10, 5, 0];

export function mosaicTiles(minutesAgo: number, valid: Date) {
  const layer = minutesAgo ? `nexrad-n0q-900913-m${String(minutesAgo).padStart(2, '0')}m` : 'nexrad-n0q-900913';
  // the valid time busts the browser cache when a new composite comes out
  return `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${layer}/{z}/{x}/{y}.png?v=${valid.getTime()}`;
}

export async function mosaicValid(): Promise<Date> {
  const response = await fetch('https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json', {
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Radar mosaic returned ${response.status}`);
  const json = await response.json();
  return new Date(json.meta.valid);
}

// ── forecast radar: the HRRR model's simulated radar ──────────────────────
// Iowa State renders it every 15 minutes out to 18 hours, in the mosaic's tile style.
// HRRR is due to be replaced by RRFS; if IEM renames these layers, only this section changes.

const IEM = 'https://mesonet.agron.iastate.edu';
/** the furthest frame IEM renders, in minutes after the run */
export const HRRR_LAST_MINUTE = 1080;

/** REFD: radar colors. REFP: rain, snow, freezing rain and sleet colors. */
export type ForecastKind = 'REFD' | 'REFP';

const pad4 = (n: number) => String(n).padStart(4, '0');

function runStamp(run: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${run.getUTCFullYear()}${p(run.getUTCMonth() + 1)}${p(run.getUTCDate())}${p(run.getUTCHours())}${p(run.getUTCMinutes())}`;
}

/** Tiles for one forecast frame. The run time is spelled out, so a new run never mixes with an old one. */
export function forecastTiles(kind: ForecastKind, run: Date, minute: number) {
  return `${IEM}/cache/tile.py/1.0.0/hrrr::${kind}-F${pad4(minute)}-${runStamp(run)}/{z}/{x}/{y}.png`;
}

/** The run a rendered frame came from, or null if IEM didn't say. */
async function runOf(minute: number): Promise<Date | null> {
  let response: Response;
  try {
    response = await fetch(`${IEM}/data/gis/images/4326/hrrr/refd_${pad4(minute)}.json`, { cache: 'no-store' });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    // IEM now and then serves an empty file while it rewrites one
    const run = new Date((JSON.parse(await response.text()) as { model_init_utc: string }).model_init_utc);
    return Number.isNaN(run.getTime()) ? null : run;
  } catch {
    return null;
  }
}

/**
 * The newest HRRR run whose frames reach `hours` ahead of now. A run's frames come out
 * over about an hour; until the furthest one needed is ready, this is the run before it.
 */
export async function forecastRun(hours: number, now = new Date()): Promise<Date> {
  const newest = await runOf(0);
  if (!newest) throw new Error('Could not reach the forecast radar');
  const wanted = (now.getTime() - newest.getTime()) / 60_000 + hours * 60;
  const far = await runOf(Math.min(HRRR_LAST_MINUTE, Math.ceil(wanted / 15) * 15));
  return far && far.getTime() < newest.getTime() ? far : newest;
}

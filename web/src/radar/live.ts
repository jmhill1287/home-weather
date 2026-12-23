// Real-time lowest tilt from the Level 2 chunks feed (unidata-nexrad-level2-chunks).
//
// Each radar writes a volume folder (numbered 1–999, wrapping) and adds a chunk of
// about 120 radials every few seconds, so the lowest tilt's reflectivity and dual-pol
// sweep is complete about 35 s after the scan starts, ahead of the Level 3 files.
// Velocity isn't taken from here (see LIVE_MOMENT in source.ts).
// Runs in the worker; keeps what it has already downloaded for the radar on screen.
import { buildSweep, readRadials, splitTilts, type Moment, type Radial } from './level2';
import type { Level3 } from './level3';

const CHUNKS = 'https://unidata-nexrad-level2-chunks.s3.amazonaws.com';

interface Session {
  volume: number;
  fetched: Set<string>;
  radials: Radial[];
  lowestDone: boolean;
  /** the download under way; a second request waits for it instead of starting its own */
  filling?: Promise<void>;
}

const sessions = new Map<string, Session>();
const lastGood = new Map<string, { key: string; sweep: Level3 }>();

async function listXml(url: string) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Live radar feed returned ${response.status}`);
  return response.text();
}

/** The newest volume number, allowing for the 999 → 1 wrap. */
export function newestVolume(numbers: number[]): number | null {
  if (!numbers.length) return null;
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  // a wrapped sequence looks like 1..40 and 650..999 with a gap between them
  if (sorted[0] <= 3 && sorted[sorted.length - 1] >= 996) {
    for (let i = 0; i < sorted.length - 1; i++) if (sorted[i + 1] - sorted[i] > 1) return sorted[i];
  }
  return sorted[sorted.length - 1];
}

async function volumes(site: string) {
  const xml = await listXml(`${CHUNKS}/?list-type=2&delimiter=%2F&prefix=${site}%2F`);
  return [...xml.matchAll(new RegExp(`<Prefix>${site}/(\\d+)/</Prefix>`, 'g'))].map((m) => Number(m[1]));
}

/** A volume's chunks. Numbers come around again every few days, so this skips any from more than a day ago. */
async function chunkKeys(site: string, volume: number, max?: number) {
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
  const folder = `${site}%2F${volume}%2F`;
  const xml = await listXml(`${CHUNKS}/?list-type=2&prefix=${folder}&start-after=${folder}${dayAgo}${max ? `&max-keys=${max}` : ''}`);
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).sort();
}

/** the volume each radar was on, and when that was last known to be its newest */
const latest = new Map<string, { volume: number; seen: number }>();
/** longer than any volume scan takes */
const OVERDUE = 12 * 60_000;

/** The radar's newest volume. The full list is 28 KB, so usually this only asks whether the next one has started. */
async function currentVolume(site: string): Promise<number | null> {
  const known = latest.get(site);
  if (known && Date.now() - known.seen < OVERDUE) {
    let volume = known.volume;
    // a few at most, after a short time away
    for (let i = 0; i < 4; i++) {
      const next = volume === 999 ? 1 : volume + 1;
      if (!(await chunkKeys(site, next, 1)).length) break;
      volume = next;
    }
    if (volume !== known.volume) latest.set(site, { volume, seen: Date.now() });
    return volume;
  }
  const volume = newestVolume(await volumes(site));
  if (volume != null) latest.set(site, { volume, seen: Date.now() });
  return volume;
}

function lowestTilt(radials: Radial[], moment: Moment) {
  const tilts = splitTilts(radials).filter(
    (t) => t.complete && t.radials[0].elevAngle < 1 && t.radials.some((r) => r.moments.has(moment)),
  );
  // reflectivity: prefer the long-range surveillance cut over the Doppler cut's copy
  const best = moment === 'REF' ? tilts.filter((t) => (t.radials[0].moments.get('REF')?.gates ?? 0) > 1500) : tilts;
  const pick = (best.length ? best : tilts).at(-1);
  return pick ? { index: splitTilts(radials).findIndex((t) => t.radials[0] === pick.radials[0]), radials: pick.radials } : null;
}

/** Download what's new. Two at once would mix up the radials' order and leave part of the circle out. */
function fill(site: string, session: Session, bunzip2: (d: Uint8Array) => Uint8Array) {
  session.filling ??= download(site, session, bunzip2).finally(() => (session.filling = undefined));
  return session.filling;
}

async function download(site: string, session: Session, bunzip2: (d: Uint8Array) => Uint8Array) {
  if (session.lowestDone) return;
  for (const key of await chunkKeys(site, session.volume)) {
    if (session.fetched.has(key)) continue;
    // chunks are numbered in order ("…-003-I"); if the next one isn't there yet, wait for it
    if (Number(key.split('-')[2]) !== session.fetched.size + 1) break;
    const response = await fetch(`${CHUNKS}/${key}`);
    if (!response.ok) break;
    session.radials.push(...readRadials(new Uint8Array(await response.arrayBuffer()), bunzip2));
    session.fetched.add(key);
    // stop once the lowest sweep is complete; dual-pol comes with reflectivity
    if (lowestTilt(session.radials, 'REF')) {
      session.lowestDone = true;
      break;
    }
  }
}

export interface LiveResult {
  key: string;
  sweep: Level3;
}

export async function liveSweep(site: string, moment: Moment, bunzip2: (d: Uint8Array) => Uint8Array): Promise<LiveResult | null> {
  // one radar at a time: a volume's lowest tilt is several MB
  for (const other of [...sessions.keys()]) if (other !== site) sessions.delete(other);
  for (const other of [...lastGood.keys()]) if (!other.startsWith(`${site}:`)) lastGood.delete(other);

  const volume = await currentVolume(site);
  if (volume == null) return lastGood.get(`${site}:${moment}`) ?? null;

  let session = sessions.get(site);
  if (!session || session.volume !== volume) {
    session = { volume, fetched: new Set(), radials: [], lowestDone: false };
    sessions.set(site, session);
  }
  await fill(site, session, bunzip2);

  let tilt = lowestTilt(session.radials, moment);
  let from = session;
  if (!tilt && !lastGood.has(`${site}:${moment}`)) {
    // just after a new volume starts: fall back to the previous one
    const previous: Session = { volume: volume === 1 ? 999 : volume - 1, fetched: new Set(), radials: [], lowestDone: false };
    await fill(site, previous, bunzip2);
    tilt = lowestTilt(previous.radials, moment);
    from = previous;
  }
  if (tilt) {
    const key = `L2:${site}:${from.volume}:${tilt.index}:${moment}`;
    const cached = lastGood.get(`${site}:${moment}`);
    if (cached?.key === key) return cached;
    const sweep = buildSweep(tilt.radials, moment);
    if (sweep) {
      const result = { key, sweep };
      lastGood.set(`${site}:${moment}`, result);
      return result;
    }
  }
  return lastGood.get(`${site}:${moment}`) ?? null;
}

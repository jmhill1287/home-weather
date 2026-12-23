import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Radial } from './level2';

// each made-up chunk is one byte, its number; six of them make the lowest tilt's full circle
const CHUNKS = 6;
const PER_CHUNK = 120;
vi.mock('./level2', async (original) => ({
  ...(await original<typeof import('./level2')>()),
  readRadials: ([n]: Uint8Array): Radial[] =>
    Array.from({ length: PER_CHUNK }, (_, i) => {
      const at = (n - 1) * PER_CHUNK + i;
      const gates = { gates: 1800, firstKm: 2, gateKm: 0.25, scale: 2, offset: 66, data: new Uint8Array(1800).fill(100) };
      return {
        az: at * 0.5 + 0.25,
        width: 0.5,
        elevNum: 1,
        elevAngle: 0.5,
        status: at === 0 ? 3 : at === CHUNKS * PER_CHUNK - 1 ? 2 : 1,
        time: 0,
        lat: 30,
        lon: -88,
        moments: new Map([
          ['REF', gates],
          ['RHO', gates],
        ]),
      };
    }),
}));
const { liveSweep } = await import('./live');

const NOW = Date.UTC(2026, 11, 23, 20, 3);
const name = (site: string, n: number, volume = 7, stamp = '20261223-200141') =>
  `${site}/${volume}/${stamp}-00${n}-${n === 1 ? 'S' : 'I'}`;
const ALL = [1, 2, 3, 4, 5, 6];

/** A feed holding one volume; `ready` lists the chunks it has so far. */
const feed = (site: string, ready: () => number[]) => bucket(() => ready().map((n) => name(site, n))).downloads;

/** The feed's bucket, holding whatever files it's given. */
function bucket(files: () => string[]) {
  const downloads: string[] = [];
  const lists: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    // later chunks answer sooner, so anything that doesn't wait its turn ends up out of order
    const n = Number(/-00(\d)-/.exec(url)?.[1] ?? 0);
    await new Promise((r) => setTimeout(r, n ? 8 - n : 1));
    let text = '';
    if (n) downloads.push(url);
    else {
      const q = new URL(url).searchParams;
      const found = files().filter((k) => k.startsWith(q.get('prefix')!) && k > (q.get('start-after') ?? ''));
      lists.push(q.has('delimiter') ? 'all volumes' : q.get('prefix')!);
      text = q.has('delimiter')
        ? [...new Set(found.map((k) => k.split('/').slice(0, 2).join('/')))].map((v) => `<Prefix>${v}/</Prefix>`).join('')
        : found.sort().slice(0, Number(q.get('max-keys') ?? 1000)).map((k) => `<Key>${k}</Key>`).join('');
    }
    return { ok: true, text: async () => text, arrayBuffer: async () => Uint8Array.of(n).buffer };
  });
  return { downloads, lists };
}

/** Share of the circle a sweep covers */
function covered(result: Awaited<ReturnType<typeof liveSweep>>) {
  const seen = new Set<number>();
  result!.sweep.startAz.forEach((a, i) => {
    for (let k = 0; k < result!.sweep.widthAz[i] * 10; k++) seen.add(Math.round(a * 10 + k) % 3600);
  });
  return seen.size / 3600;
}

describe('the live sweep', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('covers the whole circle when two products ask at once', async () => {
    const downloads = feed('KAAA', () => [1, 2, 3, 4, 5, 6]);
    const both = await Promise.all([liveSweep('KAAA', 'REF', (d) => d), liveSweep('KAAA', 'RHO', (d) => d)]);
    expect(both.map(covered)).toEqual([1, 1]);
    // and the second one didn't download everything again
    expect(downloads).toHaveLength(CHUNKS);
  });

  it('waits for a chunk that’s late instead of skipping it', async () => {
    let ready = [1, 2, 4, 5, 6];
    feed('KBBB', () => ready);
    expect(await liveSweep('KBBB', 'REF', (d) => d)).toBeNull();
    ready = [1, 2, 3, 4, 5, 6];
    expect(covered(await liveSweep('KBBB', 'REF', (d) => d))).toBe(1);
  });

  it('picks up where it left off after a failed download', async () => {
    const downloads = feed('KCCC', () => [1, 2, 3, 4, 5, 6]);
    const working = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('-004-')) throw new Error('offline');
      return working(url);
    });
    await expect(liveSweep('KCCC', 'REF', (d) => d)).rejects.toThrow('offline');
    vi.stubGlobal('fetch', working);
    expect(covered(await liveSweep('KCCC', 'REF', (d) => d))).toBe(1);
    expect(downloads).toHaveLength(CHUNKS);
  });

  const volume = async (site: string) => (await liveSweep(site, 'REF', (d) => d))?.key.split(':')[2];

  it('moves on to the next volume without listing them all again', async () => {
    let files = ALL.map((n) => name('KDDD', n, 999));
    const { lists } = bucket(() => files);
    expect(await volume('KDDD')).toBe('999');
    lists.length = 0;
    expect(await volume('KDDD')).toBe('999');
    expect(lists).toEqual(['KDDD/1/']);
    // numbers start over after 999
    files = [...files, ...ALL.map((n) => name('KDDD', n, 1, '20261223-200700'))];
    expect(await volume('KDDD')).toBe('1');
    expect(lists).not.toContain('all volumes');
  });

  it('isn’t fooled by an old volume with the next number', async () => {
    const files = [...ALL.map((n) => name('KEEE', n, 7)), ...ALL.map((n) => name('KEEE', n, 8, '20261219-031500'))];
    let shown = files.filter((k) => k.includes('/7/'));
    bucket(() => shown);
    expect(await volume('KEEE')).toBe('7');
    shown = files;
    expect(await volume('KEEE')).toBe('7');
  });

  it('looks through them all when the next one is overdue, in case the radar skipped a number', async () => {
    let files = ALL.map((n) => name('KFFF', n, 7));
    const { lists } = bucket(() => files);
    expect(await volume('KFFF')).toBe('7');
    files = [...files, ...ALL.map((n) => name('KFFF', n, 11, '20261223-201400'))];
    expect(await volume('KFFF')).toBe('7');
    vi.setSystemTime(NOW + 13 * 60_000);
    lists.length = 0;
    expect(await volume('KFFF')).toBe('11');
    expect(lists).toContain('all volumes');
  });
});

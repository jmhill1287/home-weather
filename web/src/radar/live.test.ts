import { afterEach, describe, expect, it, vi } from 'vitest';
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

const name = (site: string, n: number) => `${site}/7/20261223-200141-00${n}-${n === 1 ? 'S' : 'I'}`;

/** A feed holding one volume; `ready` lists the chunks it has so far. */
function feed(site: string, ready: () => number[]) {
  const downloads: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    // later chunks answer sooner, so anything that doesn't wait its turn ends up out of order
    const n = Number(/-00(\d)-/.exec(url)?.[1] ?? 0);
    await new Promise((r) => setTimeout(r, n ? 8 - n : 1));
    if (n) downloads.push(url);
    const text = url.includes('delimiter')
      ? `<Prefix>${site}/7/</Prefix>`
      : url.includes(`prefix=${site}%2F7%2F`)
        ? ready().map((i) => `<Key>${name(site, i)}</Key>`).join('')
        : '';
    return { ok: true, text: async () => text, arrayBuffer: async () => Uint8Array.of(n).buffer };
  });
  return downloads;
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
  afterEach(() => void vi.unstubAllGlobals());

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
});

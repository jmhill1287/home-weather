import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Level3 } from './level3';
import { dropOlder, firstSending, listScans, loadLive, loadScan } from './source';

const MIN = 60_000;
const HOUR = 60 * MIN;
const pad = (n: number) => String(n).padStart(2, '0');
function key(product: string, ms: number) {
  const d = new Date(ms);
  return `${product}_${d.getUTCFullYear()}_${pad(d.getUTCMonth() + 1)}_${pad(d.getUTCDate())}_${pad(d.getUTCHours())}_${pad(d.getUTCMinutes())}_${pad(d.getUTCSeconds())}`;
}

describe('listing scans', () => {
  /** the archive's files, with when each arrived */
  let files: { key: string; arrived: number }[] = [];
  let returned = 0;
  const T = Date.UTC(2025, 3, 2, 22, 0);
  const add = (product: string, from: number, to: number, every: number, delay = 2 * MIN) => {
    for (let t = from; t <= to; t += every) files.push({ key: key(product, t), arrived: t + delay });
  };
  const there = () => files.filter((f) => f.arrived <= Date.now()).map((f) => f.key).sort();
  /** the right answer: read all of today's and yesterday's names */
  const expected = (product: string, count: number) => {
    const days = [Date.now() - 24 * HOUR, Date.now()].map((ms) => key(product, ms).slice(0, product.length + 11));
    return there().filter((k) => days.some((d) => k.startsWith(d))).slice(-count);
  };
  const names = async (product: string, count = 8) => (await listScans(`K${product.slice(0, 3)}`, product.slice(4), count)).map((r) => r.key);

  beforeEach(() => {
    vi.useFakeTimers({ now: T });
    files = [];
    returned = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      const q = new URL(url).searchParams;
      const found = there()
        .filter((k) => k.startsWith(q.get('prefix')!) && k > (q.get('start-after') ?? ''))
        .slice(0, Number(q.get('max-keys') ?? 1000));
      returned += found.length;
      return { ok: true, text: async () => found.map((k) => `<Key>${k}</Key>`).join('') };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows a busy radar through midnight, asking for little each time', async () => {
    add('AAA_N0B', T - 30 * HOUR, T + 6 * HOUR, 2 * MIN);
    await names('AAA_N0B');
    // the first look goes back 2 hours, not the whole day
    expect(returned).toBeLessThanOrEqual(60);
    for (let minute = 0; minute < 240; minute++) {
      vi.advanceTimersByTime(MIN);
      returned = 0;
      expect(await names('AAA_N0B')).toEqual(expected('AAA_N0B', 8));
      expect(returned).toBeLessThanOrEqual(8);
    }
  });

  it('finds the nearest radar that is still sending', async () => {
    add('AAA_N0B', T - 3 * HOUR, T - 40 * MIN, 5 * MIN); // stopped
    add('BBB_N0C', T - HOUR, T, 5 * MIN); // sending, but not this product
    add('CCC_N0B', T - HOUR, T, 10 * MIN); // slow, but still going
    add('DDD_N0B', T - HOUR, T, 5 * MIN);
    expect(await firstSending(['KAAA', 'KBBB', 'KCCC', 'KDDD'], 'B')).toBe('KCCC');
    expect(returned).toBeLessThanOrEqual(4);
    expect(await firstSending(['KAAA', 'KBBB'], 'B')).toBeNull();
    expect(await firstSending([], 'B')).toBeNull();
  });

  it('picks up a file that arrives after a newer one', async () => {
    add('BBB_N0B', T - 3 * HOUR, T, 5 * MIN);
    files.push({ key: key('BBB_N0B', T - 12 * MIN), arrived: T + 3 * MIN });
    expect(await names('BBB_N0B')).not.toContain(key('BBB_N0B', T - 12 * MIN));
    vi.advanceTimersByTime(4 * MIN);
    expect(await names('BBB_N0B')).toContain(key('BBB_N0B', T - 12 * MIN));
    expect(await names('BBB_N0B')).toEqual(expected('BBB_N0B', 8));
  });

  it('keeps showing the last scans while a radar is down, and picks up when it’s back', async () => {
    add('CCC_N0B', T - 20 * HOUR, T, 5 * MIN);
    add('CCC_N0B', T + 9 * HOUR, T + 12 * HOUR, 5 * MIN);
    for (let i = 0; i < 48; i++) {
      expect(await names('CCC_N0B')).toEqual(expected('CCC_N0B', 8));
      vi.advanceTimersByTime(15 * MIN);
    }
  });

  it('catches up after the phone has been asleep', async () => {
    add('DDD_N0B', T - 30 * HOUR, T + 60 * HOUR, 2 * MIN);
    await names('DDD_N0B');
    for (const hours of [1, 5, 40]) {
      vi.advanceTimersByTime(hours * HOUR);
      expect(await names('DDD_N0B')).toEqual(expected('DDD_N0B', 8));
    }
  });

  it('finds the last scans of a radar that went quiet before the app opened', async () => {
    add('EEE_N0B', T - 30 * HOUR, T - 25 * HOUR, 5 * MIN);
    expect(await names('EEE_N0B')).toEqual(expected('EEE_N0B', 8));
    expect(await names('EEE_N0B')).toHaveLength(8);
    expect(await names('FFF_N0B')).toEqual([]);
  });

  it('works with slow scans, and more of them than fit in 2 hours', async () => {
    add('GGG_NST', T - 30 * HOUR, T + 6 * HOUR, 11 * MIN);
    for (let i = 0; i < 20; i++) {
      expect(await names('GGG_NST', 12)).toEqual(expected('GGG_NST', 12));
      vi.advanceTimersByTime(7 * MIN);
    }
  });
});

describe('scans kept in memory', () => {
  const decoded: string[] = [];
  const liveAsks: (string | undefined)[] = [];
  const ref = (k: string) => ({ key: k, url: k, time: new Date() });
  const loop = (product: string, from: number, n = 8) => Array.from({ length: n }, (_, i) => ref(`${product}_${1000 + from + i}`));
  const load = (refs: { key: string; url: string; time: Date }[]) => Promise.all(refs.map(loadScan));

  // the worker, answering at once
  class FakeWorker {
    onmessage?: (e: { data: unknown }) => void;
    postMessage(m: { id: number; kind: string; url: string; have?: string }) {
      if (m.kind === 'live') liveAsks.push(m.have);
      else decoded.push(m.url);
      const same = m.kind === 'live' && m.have === 'L2:1';
      const data = same ? { id: m.id, ok: true, same: true } : { id: m.id, ok: true, key: 'L2:1', l3: {} as Level3, mesh: {} };
      queueMicrotask(() => this.onmessage?.({ data }));
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  beforeEach(() => void vi.stubGlobal('Worker', FakeWorker));

  it('are dropped once they leave the loop', async () => {
    await load(loop('AAA_N0B', 0));
    dropOlder(loop('AAA_N0B', 3));
    decoded.length = 0;
    await load(loop('AAA_N0B', 0));
    expect(decoded).toEqual(['AAA_N0B_1000', 'AAA_N0B_1001', 'AAA_N0B_1002']);
  });

  it('leave other products and radars alone', async () => {
    await load([...loop('BBB_N0B', 0, 2), ...loop('BBB_N0G', 0, 2), ...loop('CCC_N0B', 0, 2)]);
    dropOlder(loop('BBB_N0G', 5));
    decoded.length = 0;
    await load([...loop('BBB_N0B', 0, 2), ...loop('BBB_N0G', 0, 2), ...loop('CCC_N0B', 0, 2)]);
    expect(decoded).toEqual(['BBB_N0G_1000', 'BBB_N0G_1001']);
  });

  it('hold two loops, dropping the one used longest ago', async () => {
    const [refl, vel, cc] = ['DDD_N0B', 'DDD_N0G', 'DDD_N0C'].map((p) => loop(p, 0));
    await load(refl);
    await load(vel);
    await load(refl);
    await load(cc);
    decoded.length = 0;
    await load(refl);
    expect(decoded).toEqual([]);
    await load(vel);
    expect(decoded).toHaveLength(8);
  });

  it('ask for a live sweep only when it’s new', async () => {
    const first = await loadLive('KAAA', 'B');
    expect(await loadLive('KAAA', 'B')).toBe(first);
    // another product takes its place, so coming back asks for it again
    await loadLive('KAAA', 'C');
    expect(await loadLive('KAAA', 'B')).not.toBeNull();
    expect(liveAsks).toEqual([undefined, 'L2:1', undefined, undefined]);
  });
});

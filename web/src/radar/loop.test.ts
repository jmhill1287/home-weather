import { describe, expect, it } from 'vitest';
import { loadOrder, nearest } from './loop';

const at = (minute: number) => Date.UTC(2025, 3, 2, 22, minute);
const times = (...minutes: number[]) => minutes.map((m) => new Date(at(m)));

describe('the scan nearest a time', () => {
  it('stays on the same scan as older ones load in and new ones arrive', () => {
    const loaded = times(20, 25, 30);
    expect(nearest(loaded, at(25))).toBe(1);
    expect(nearest([...times(10, 15), ...loaded], at(25))).toBe(3);
    expect(nearest(times(25, 30, 35), at(25))).toBe(0);
  });

  it('finds the closest when a product has no scan at that moment', () => {
    expect(nearest(times(10, 16, 22), at(20))).toBe(2);
    expect(nearest(times(10, 16, 22), at(17))).toBe(1);
    // the moment has left the loop: the oldest scan is the closest left
    expect(nearest(times(30, 35), at(20))).toBe(0);
    expect(nearest([], at(20))).toBe(-1);
  });
});

describe('loading order', () => {
  const order = (scans: Date[], shown: number | null) => loadOrder(scans, (t) => t, shown).map((t) => t.getUTCMinutes());

  it('is newest first', () => {
    expect(order(times(10, 15, 20), null)).toEqual([20, 15, 10]);
    expect(order([], at(10))).toEqual([]);
  });

  it('starts with the scan being looked at', () => {
    expect(order(times(10, 15, 20, 25), at(15))).toEqual([15, 25, 20, 10]);
  });
});

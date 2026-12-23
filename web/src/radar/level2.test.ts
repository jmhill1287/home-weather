import { describe, expect, it } from 'vitest';
import { radialEdges } from './level2';

/** Gaps (positive) and overlaps (negative) between neighbors around the circle, in degrees. */
function gaps(radials: { az: number; width: number }[]) {
  const { start, width } = radialEdges(radials);
  const order = radials.map((_, i) => i).sort((a, b) => radials[a].az - radials[b].az);
  return order.map((i, k) => {
    const next = order[(k + 1) % order.length];
    return ((start[next] - start[i] - width[i] + 540) % 360) - 180;
  });
}

describe('the edges of a live sweep', () => {
  // half a degree apart give or take a tenth, starting mid-circle as a real sweep does
  const wobble = (i: number) => ((i * 7919) % 200) / 1000 - 0.1;
  const sweep = Array.from({ length: 720 }, (_, i) => ({ az: (211.3 + i * 0.5 + wobble(i) + 360) % 360, width: 0.5 }));

  it('meet all the way around, through north', () => {
    for (const gap of gaps(sweep)) expect(Math.abs(gap)).toBeLessThan(0.001);
    const { width } = radialEdges(sweep);
    expect(Math.min(...width)).toBeGreaterThan(0.25);
    expect(Math.max(...width)).toBeLessThan(0.75);
  });

  it('leave a missing radial blank instead of smearing its neighbors over it', () => {
    const wide = gaps(sweep.filter((_, i) => i !== 300)).filter((gap) => gap > 0.001);
    expect(wide).toHaveLength(1);
    expect(wide[0]).toBeGreaterThan(0.3);
    expect(wide[0]).toBeLessThan(0.7);
  });

  it('share the space where the end of a sweep overlaps its start', () => {
    const over = [...sweep, { az: sweep[0].az + 0.02, width: 0.5 }, { az: sweep[1].az + 0.03, width: 0.5 }];
    for (const gap of gaps(over)) expect(Math.abs(gap)).toBeLessThan(0.001);
  });

  it('are the radial’s own when there’s only one', () => {
    const { start, width } = radialEdges([{ az: 0.1, width: 1 }]);
    expect([start[0], width[0]]).toEqual([expect.closeTo(359.6, 3), 1]);
  });
});

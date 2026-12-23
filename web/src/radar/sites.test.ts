import { describe, expect, it } from 'vitest';
import { sitesNear } from './sites';

describe('the nearest radar', () => {
  it('is the one the weather service assigns', () => {
    const nearest = (lat: number, lon: number) => sitesNear({ lat, lon })[0].id;
    expect(nearest(30.69, -88.04)).toBe('KMOB');
    expect(nearest(35.22, -97.44)).toBe('KTLX');
    expect(nearest(37.08, -88.6)).toBe('KPAH');
    // Hammond took over from the old New Orleans radar
    expect(nearest(29.95, -90.07)).toBe('KHDC');
  });
});

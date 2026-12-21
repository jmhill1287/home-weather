import { describe, expect, it } from 'vitest';
import { distanceKm, distanceToKm } from './geo';

describe('distance to an area', () => {
  // a watch-shaped box, 4° of longitude wide and 1° tall, centered on 36° N
  const box = {
    type: 'Polygon',
    coordinates: [
      [
        [-90, 35.5],
        [-86, 35.5],
        [-86, 36.5],
        [-90, 36.5],
        [-90, 35.5],
      ],
    ],
  };

  it('is 0 inside', () => {
    expect(distanceToKm(box, -88, 36)).toBe(0);
  });
  it('measures to the nearest side, not the nearest corner', () => {
    // half a degree north of the middle of the top side: about 56 km, while the corners are over 180 km away
    const km = distanceToKm(box, -88, 37);
    expect(km).toBeCloseTo(distanceKm(37, -88, 36.5, -88), 0);
    expect(km).toBeLessThan(60);
  });
  it('measures to a corner past the end of a side', () => {
    expect(distanceToKm(box, -85, 37.5)).toBeCloseTo(distanceKm(37.5, -85, 36.5, -86), -1);
  });
  it('measures to a point', () => {
    expect(distanceToKm({ type: 'Point', coordinates: [-86, 36] }, -86, 37)).toBeCloseTo(distanceKm(37, -86, 36, -86));
  });
  it('is Infinity with nothing to measure to', () => {
    expect(distanceToKm(null, -86, 36)).toBe(Infinity);
  });
});

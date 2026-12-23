import { describe, expect, it } from 'vitest';
import { hasFeature, pickHere, pickItems, type Pickable } from './picks';

/** A map with radar and storms on it, whose contents the tests change under an open popup. */
function map() {
  const now = { reading: 29 as number | null, hidden: false, storms: [{ properties: { id: 'W7' } }], speed: 30 };
  const layers = new Map<string, Pickable>([
    [
      'radar',
      {
        pickAt: () => (now.hidden || now.reading == null ? null : { title: `${now.reading} dBZ` }),
        noneAt: () => (now.hidden ? null : { title: 'No echo' }),
      },
    ],
    [
      'storms',
      {
        describe: (f) => ({ title: `Storm ${f.properties.id}`, detail: `${now.speed} mph` }),
        has: (f) => hasFeature(now.storms, f),
      },
    ],
  ]);
  const tap = (features = now.storms) => pickHere(layers, -88, 30, () => features);
  return { now, layers, tap };
}
const titles = (items: { title: string }[]) => items.map((i) => i.title);

describe('an open popup', () => {
  it('follows the radar as the frame changes', () => {
    const { now, layers, tap } = map();
    const picks = tap([]);
    expect(titles(pickItems(layers, picks))).toEqual(['29 dBZ']);
    now.reading = 41;
    expect(titles(pickItems(layers, picks))).toEqual(['41 dBZ']);
    now.reading = null;
    expect(titles(pickItems(layers, picks))).toEqual(['No echo']);
  });

  it('has nothing left to say once the radar is hidden', () => {
    const { now, layers, tap } = map();
    const picks = tap([]);
    now.hidden = true;
    expect(pickItems(layers, picks)).toEqual([]);
  });

  it('stays quiet about the radar when the tap found no echo', () => {
    const { now, layers, tap } = map();
    now.reading = null;
    expect(pickItems(layers, tap([]))).toEqual([]);
    expect(titles(pickItems(layers, tap()))).toEqual(['Storm W7']);
  });

  it('can say there’s no echo, then follow one that arrives', () => {
    const { now, layers } = map();
    const reading = () => (now.reading == null ? { title: 'No echo', quiet: true } : { title: `${now.reading} dBZ` });
    layers.set('radar', { pickAt: reading });
    now.reading = null;
    const picks = pickHere(layers, -88, 30, () => []);
    expect(pickItems(layers, picks)).toEqual([{ title: 'No echo', quiet: true }]);
    now.reading = 41;
    expect(pickItems(layers, picks)).toEqual([{ title: '41 dBZ' }]);
  });

  it('updates a storm, and drops it when it’s gone', () => {
    const { now, layers, tap } = map();
    const picks = tap();
    expect(titles(pickItems(layers, picks))).toEqual(['Storm W7', '29 dBZ']);
    now.speed = 45;
    expect(pickItems(layers, picks)[0].detail).toBe('45 mph');
    now.storms = [{ properties: { id: 'L0' } }];
    expect(titles(pickItems(layers, picks))).toEqual(['29 dBZ']);
  });

  it('lists the same thing once when it’s drawn as a fill and a line', () => {
    const { layers, tap } = map();
    expect(titles(pickItems(layers, tap([{ properties: { id: 'W7' } }, { properties: { id: 'W7' } }])))).toEqual(['Storm W7', '29 dBZ']);
  });
});

describe('matching features read back from the map', () => {
  it('skips nested values, which come back as text', () => {
    const drawn = [{ properties: { title: 'Tornado Watch', counties: ['A', 'B'] } }];
    expect(hasFeature(drawn, { properties: { title: 'Tornado Watch', counties: '["A","B"]' } })).toBe(true);
    expect(hasFeature(drawn, { properties: { title: 'Flood Watch' } })).toBe(false);
  });
});

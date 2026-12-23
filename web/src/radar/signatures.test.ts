import { describe, expect, it } from 'vitest';
import { parseStormProduct } from './level3';
import { detailLines, stormLayers } from './storms';

/**
 * A storm file holding only what the parser reads: the header and the table of storms.
 * With circles (quarter kilometers from the radar), it's a mesocyclone file instead of composite reflectivity.
 */
function composite(pages: string[][], circles?: { id: string; x: number; y: number; radius: number }[]) {
  const packet = (line: string) => {
    const b = new Uint8Array(10 + line.length);
    const v = new DataView(b.buffer);
    v.setUint16(0, 8); // a line of text
    v.setUint16(2, 6 + line.length);
    for (let i = 0; i < line.length; i++) b[10 + i] = line.charCodeAt(i);
    return b;
  };
  const drawn = (circles ?? []).flatMap(({ id, x, y, radius }) => {
    const b = new Uint8Array(12);
    const v = new DataView(b.buffer);
    [20, 8, x, y, 9, radius].forEach((n, i) => v.setInt16(i * 2, n));
    return [b, packet(id)];
  });
  const layer = drawn.reduce((n, x) => n + x.length, 0);
  const symbols = circles ? 16 + layer : 0;
  // packet 10 draws the table's rules; the parser has to step over it
  const rules = Uint8Array.from([0, 10, 0, 4, 0, 1, 0, 2]);
  const body = pages.flatMap((lines, i) => {
    const parts = [rules, ...lines.map(packet)];
    const length = parts.reduce((n, x) => n + x.length, 0);
    return [Uint8Array.from([0, i + 1, length >> 8, length & 255]), ...parts];
  });
  const table = body.reduce((n, x) => n + x.length, 10);
  const out = new Uint8Array(120 + symbols + (pages.length ? table : 0));
  const v = new DataView(out.buffer);
  const hw = (n: number, x: number) => v.setInt16((n - 1) * 2, x);
  hw(16, circles ? 141 : 37);
  hw(10, -1);
  v.setInt32((11 - 1) * 2, 37068); // Paducah
  v.setInt32((13 - 1) * 2, -88772);
  hw(21, 20181); // April 2, 2025
  v.setUint32((22 - 1) * 2, 85952); // 23:52:32
  let p = 120;
  if (circles) {
    v.setInt32((55 - 1) * 2, p / 2);
    v.setInt16(p, -1);
    v.setInt16(p + 2, 1);
    v.setInt16(p + 8, 1); // one layer
    v.setInt16(p + 10, -1);
    v.setInt32(p + 12, layer);
    p += 16;
    for (const part of drawn) {
      out.set(part, p);
      p += part.length;
    }
  }
  if (!pages.length) return out;
  v.setInt32((57 - 1) * 2, p / 2);
  v.setInt16(p, -1);
  v.setInt16(p + 2, 2);
  v.setInt32(p + 4, table);
  v.setInt16(p + 8, pages.length);
  p += 10;
  for (const part of body) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}
const HEAD = ' STM ID  AZ/RAN TVS  MDA  POSH/POH/MX SIZE VIL DBZM  HT  TOP  FCST MVMT ';

describe('tornado vortex signatures', () => {
  // the first rows are Paducah's, 6:52 PM on April 2, 2025
  const file = composite([
    [
      HEAD,
      '    W7  284/ 40 TVS     7   50/ 70/ 1.00    15  61 22.4  22.4    NEW    ',
      '    L0  336/ 55 TVS     5   30/100/ 0.75    41  61  9.5  29.8  213/ 56  ',
      '    U6  229/ 99 NONE   14   50/100/ 1.00    55  55 20.8  48.2  226/ 45  ',
    ],
    [HEAD, '    B1   90/ 10 ETVS    4   60/100/ 1.25    61  60 15.6  44.2  245/ 47  '],
  ]);

  it('come from the table of storms, on every page', () => {
    const product = parseStormProduct(file);
    expect(product.time.toISOString()).toBe('2025-04-02T23:52:32.000Z');
    expect(product.features.map((f) => [f.id, f.kind])).toEqual([
      ['W7', 'tvs'],
      ['L0', 'tvs'],
      ['B1', 'etvs'],
    ]);
  });

  it('sit on the storm: azimuth and nautical miles from the radar', () => {
    const [w7, , b1] = parseStormProduct(file).features;
    expect(w7.x).toBeCloseTo(-71.88, 1);
    expect(w7.y).toBeCloseTo(17.92, 1);
    expect([b1.x, b1.y]).toEqual([expect.closeTo(18.52, 2), expect.closeTo(0, 5)]);
    // 40 nautical miles west-northwest of Paducah
    const [lon, lat] = (stormLayers(undefined, parseStormProduct(file), undefined).tvs.features[0].geometry as { coordinates: number[] }).coordinates;
    expect(lon).toBeCloseTo(-89.58, 1);
    expect(lat).toBeCloseTo(37.23, 1);
  });

  it('are none when the radar isn’t tracking storms', () => {
    expect(parseStormProduct(composite([])).features).toEqual([]);
    expect(parseStormProduct(composite([[HEAD]])).features).toEqual([]);
  });
});

describe('storm details', () => {
  const row = (rest: string) => {
    const product = parseStormProduct(composite([[HEAD, `    W7  284/ 40 ${rest}`]]));
    const details = product.details!.get('W7');
    return { signatures: product.features.length, lines: details && detailLines(details) };
  };

  it('are the rotation, hail and height from the table', () => {
    expect(row('NONE   14   50/100/ 1.25    55  55 20.8  48.2  226/ 45  ').lines).toEqual([
      'Rotation strength 14 of 25',
      'Hail possible, up to 1.25 in',
      'Top about 48,200 ft',
    ]);
    expect(row('NONE    3    0/ 40/<0.50    12  48 10.2  22.1  226/ 45  ').lines).toEqual([
      'Weak rotation',
      'Small hail possible',
      'Top about 22,100 ft',
    ]);
  });

  it('leave out hail and rotation when there’s none, and say when hail can’t be judged', () => {
    expect(row('NONE NONE    0/  0/ 0.00     8  50  0.3 > 2.6  284/ 21  ').lines).toEqual(['Top above 2,600 ft']);
    expect(row('NONE NONE   UNKNOWN         10  46 15.4  15.4    NEW    ').lines).toEqual([
      'Too far from the radar to judge hail',
      'Top about 15,400 ft',
    ]);
  });

  it('never cost a tornado signature: one still counts when the rest of its row can’t be read', () => {
    expect(row('TVS     9   ??? garbled')).toEqual({ signatures: 1, lines: undefined });
  });
});

describe('mesocyclones', () => {
  const table = [
    ' CIR STMID 526    W6 921    K2',
    ' SR   LLRV  10L   63   8    44',
    ' AZ    RAN 092    45 207   108',
    ' HGT  MXRV   4    63  14    44',
    ' BASE DPTH < 4   >40 <14   >21',
  ];
  const circles = [
    { id: '526 ', x: 331, y: -14, radius: 5 },
    { id: '921 ', x: -365, y: -713, radius: 7 },
    { id: '77  ', x: 0, y: 40, radius: 5 },
  ];

  it('get their strength from the table, by number', () => {
    const [a, b, c] = parseStormProduct(composite([table], circles)).features;
    expect([a.kind, a.id, a.rank, a.radiusKm]).toEqual(['meso', '526', 10, 1.25]);
    expect(a.spinKmh).toBeCloseTo(116.7, 1);
    expect([b.id, b.rank]).toEqual(['921', 8]);
    // the table only has room for the 36 strongest
    expect([c.id, c.rank]).toEqual(['77', undefined]);
  });

  it('are still drawn without a table', () => {
    const product = parseStormProduct(composite([], circles));
    expect(product.features).toHaveLength(3);
    expect(stormLayers(undefined, undefined, product).meso.features[0].properties).toMatchObject({ rank: 0, spinKmh: 0 });
  });
});

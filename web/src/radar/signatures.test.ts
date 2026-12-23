import { describe, expect, it } from 'vitest';
import { parseStormProduct } from './level3';
import { stormLayers } from './storms';

/** A composite reflectivity file holding only what the parser reads: the header and the table of storms. */
function composite(pages: string[][]) {
  const packet = (line: string) => {
    const b = new Uint8Array(10 + line.length);
    const v = new DataView(b.buffer);
    v.setUint16(0, 8); // a line of text
    v.setUint16(2, 6 + line.length);
    for (let i = 0; i < line.length; i++) b[10 + i] = line.charCodeAt(i);
    return b;
  };
  // packet 10 draws the table's rules; the parser has to step over it
  const rules = Uint8Array.from([0, 10, 0, 4, 0, 1, 0, 2]);
  const body = pages.flatMap((lines, i) => {
    const parts = [rules, ...lines.map(packet)];
    const length = parts.reduce((n, x) => n + x.length, 0);
    return [Uint8Array.from([0, i + 1, length >> 8, length & 255]), ...parts];
  });
  const table = body.reduce((n, x) => n + x.length, 10);
  const out = new Uint8Array(120 + (pages.length ? table : 0));
  const v = new DataView(out.buffer);
  const hw = (n: number, x: number) => v.setInt16((n - 1) * 2, x);
  hw(16, 37);
  hw(10, -1);
  v.setInt32((11 - 1) * 2, 37068); // Paducah
  v.setInt32((13 - 1) * 2, -88772);
  hw(21, 20181); // April 2, 2025
  v.setUint32((22 - 1) * 2, 85952); // 23:52:32
  if (!pages.length) return out;
  v.setInt32((57 - 1) * 2, 60);
  v.setInt16(120, -1);
  v.setInt16(122, 2);
  v.setInt32(124, table);
  v.setInt16(128, pages.length);
  let p = 130;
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

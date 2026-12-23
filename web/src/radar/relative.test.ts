import { describe, expect, it } from 'vitest';
import { parseMeanMotion, valueAt, type Level3 } from './level3';
import { motionAt, stormRelative, tracking, type TimedMotion } from './relative';
import { hasLive } from './source';

const T = new Date('2023-03-31T19:22:15Z');
const at = (minutes: number) => new Date(T.getTime() + minutes * 60_000);
const ms = (v: number) => v * 3.6; // m/s → km/h

/** One 0.5 m/s velocity gate repeated on radials pointing north, east, south and west. */
function scan(values: (number | 'none' | 'folded')[]): Level3 {
  const lut = new Float32Array(256).fill(NaN);
  for (let i = 2; i < 256; i++) lut[i] = -63.5 + (i - 2) * 0.5;
  const row = values.map((v) => (v === 'none' ? 0 : v === 'folded' ? 1 : Math.round((v + 63.5) / 0.5) + 2));
  return {
    product: 154,
    lat: 35,
    lon: -92,
    heightFt: 0,
    vcp: 212,
    time: T,
    elevation: 0.5,
    firstGateKm: 0,
    nbins: row.length,
    gateKm: 0.25,
    nradials: 4,
    startAz: Float32Array.from([359.75, 89.75, 179.75, 269.75]),
    widthAz: new Float32Array(4).fill(0.5),
    levels: Uint8Array.from([...row, ...row, ...row, ...row]),
    lut,
  };
}
const value = (l3: Level3, radial: number, gate = 0) => l3.lut[l3.levels[radial * l3.nbins + gate]];
const [NORTH, EAST, SOUTH, WEST] = [0, 1, 2, 3];
/** within 1 mph: new values land on steps of up to about 0.8 m/s */
const near = (actual: number | null | undefined, expected: number) => expect(Math.abs(actual! - expected)).toBeLessThan(0.45);

describe('storm relative velocity', () => {
  it('takes out the storms’ motion along each radial', () => {
    // storms moving east at 20 m/s, air standing still
    const out = stormRelative(scan([0]), { bearing: 90, kmh: ms(20) });
    near(value(out, EAST), -20);
    near(value(out, WEST), 20);
    near(value(out, NORTH), 0);
    near(value(out, SOUTH), 0);
  });

  it('reads zero where the air moves with the storms', () => {
    const out = stormRelative(scan([20]), { bearing: 90, kmh: ms(20) });
    near(value(out, EAST), 0);
  });

  it('keeps empty and range-folded gates as they are', () => {
    const out = stormRelative(scan(['none', 'folded', 10]), { bearing: 90, kmh: ms(20) });
    expect([...out.levels.slice(0, 2)]).toEqual([0, 1]);
    near(value(out, NORTH, 2), 10);
  });

  it('doesn’t clip the strongest winds', () => {
    const out = stormRelative(scan([-63.5, 63]), { bearing: 90, kmh: ms(35) });
    near(value(out, EAST, 0), -98.5);
    near(value(out, WEST, 1), 98);
  });

  it('leaves the original scan alone, and can be read by tapping', () => {
    const original = scan([10, 10, 10, 10, 10, 10, 10, 10]);
    const before = [...original.levels];
    const out = stormRelative(original, { bearing: 0, kmh: ms(15) });
    expect([...original.levels]).toEqual(before);
    // a spot 1 km north of the radar
    near(valueAt(out, -92, 35 + 1 / 111.2)?.value, -5);
  });
});

describe('which motion a scan uses', () => {
  const east = { bearing: 90, kmh: 50 };
  const north = { bearing: 0, kmh: 60 };

  it('is the newest one issued by the time of the scan', () => {
    const list: TimedMotion[] = [{ time: at(0), motion: east }, { time: at(5), motion: north }];
    expect(motionAt(list, at(0))).toBe(east);
    expect(motionAt(list, at(3))).toBe(east); // a rescan partway through the volume
    expect(motionAt(list, at(5))).toBe(north);
  });

  it('skips scans with no storms tracked, and falls forward to the first motion', () => {
    const list: TimedMotion[] = [{ time: at(0), motion: null }, { time: at(5), motion: east }, { time: at(10), motion: null }];
    expect(motionAt(list, at(0))).toBe(east);
    expect(motionAt(list, at(10))).toBe(east);
    expect(motionAt([{ time: at(0), motion: null }], at(0))).toBeNull();
  });

  it('counts as tracking through a gap of 15 minutes, not longer', () => {
    const list: TimedMotion[] = [{ time: at(0), motion: east }, { time: at(5), motion: null }];
    expect(tracking(list, at(15))).toBe(true);
    expect(tracking(list, at(16))).toBe(false);
    expect(tracking([], at(0))).toBe(false);
  });

  it('doesn’t count motion that stopped arriving while velocity kept coming', () => {
    expect(tracking([{ time: at(0), motion: east }], at(60))).toBe(false);
  });
});

describe('the motion in the radar’s storm relative file', () => {
  /** A header with only the fields that are read, as in the archive's files. */
  function file(product: number, knotsTenths: number, fromTenths: number) {
    const wmo = 'SDUS34 KLZK 311922\r\r\nN0SLZK\r\r\n';
    const bytes = new Uint8Array(wmo.length + 120);
    bytes.set([...wmo].map((c) => c.charCodeAt(0)));
    const view = new DataView(bytes.buffer, wmo.length);
    const put = (n: number, v: number) => view.setUint16((n - 1) * 2, v);
    put(16, product);
    put(21, T.getTime() / 86_400_000 + 1);
    view.setUint32(21 * 2, (T.getTime() % 86_400_000) / 1000);
    put(51, knotsTenths);
    put(52, fromTenths);
    return bytes;
  }

  it('is turned to the direction the storms are heading, in km/h', () => {
    const { time, motion } = parseMeanMotion(file(56, 539, 2386)); // Little Rock, 53.9 kt from 238.6°
    expect(time).toEqual(T);
    expect(motion!.bearing).toBeCloseTo(58.6, 5);
    expect(motion!.kmh).toBeCloseTo(99.8, 1);
  });

  it('is null when the radar is tracking no storms', () => {
    expect(parseMeanMotion(file(56, 0, 0)).motion).toBeNull();
  });

  it('refuses other products', () => {
    expect(() => parseMeanMotion(file(58, 539, 2386))).toThrow();
  });
});

describe('the live Level 2 sweep', () => {
  it('is never used for velocity, whose raw winds can read backward', () => {
    expect(hasLive('G')).toBe(false);
    expect(hasLive('B')).toBe(true);
  });
});

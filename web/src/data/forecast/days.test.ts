import { describe, expect, it } from 'vitest';
import { addDays, daysFromHours, durationHours, gridHours, localParts } from './days';
import { emptyHour, type HourWx } from './types';

const CHICAGO = 'America/Chicago';

describe('localParts', () => {
  it('gives the date and hour at the place', () => {
    expect(localParts(new Date('2026-12-17T13:00:00Z'), CHICAGO)).toEqual({ date: '2026-12-17', hour: 7 });
    expect(localParts(new Date('2026-12-18T05:00:00Z'), CHICAGO)).toEqual({ date: '2026-12-17', hour: 23 });
    expect(localParts(new Date('2026-12-18T06:00:00Z'), CHICAGO)).toEqual({ date: '2026-12-18', hour: 0 });
  });
  it('follows daylight saving time', () => {
    // clocks jump from 2 AM CST to 3 AM CDT at 08:00 UTC on March 14, 2027
    expect(localParts(new Date('2027-03-14T07:30:00Z'), CHICAGO).hour).toBe(1);
    expect(localParts(new Date('2027-03-14T08:30:00Z'), CHICAGO).hour).toBe(3);
  });
});

it('addDays crosses months and years', () => {
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
});

describe('NWS gridpoint layers', () => {
  it('reads ISO 8601 durations in hours', () => {
    expect(durationHours('PT6H')).toBe(6);
    expect(durationHours('P1DT18H')).toBe(42);
    expect(durationHours('P5DT12H')).toBe(132);
    expect(durationHours('PT30M')).toBe(0.5);
  });
  it('splits amounts and holds levels across the hours they cover', () => {
    const values = [{ validTime: '2026-12-17T00:00:00+00:00/PT6H', value: 6 }];
    const split = gridHours(values, 'split');
    const hold = gridHours(values, 'hold');
    expect(split.size).toBe(6);
    expect([...split.values()].reduce((a, b) => a + b)).toBeCloseTo(6);
    expect([...hold.values()]).toEqual([6, 6, 6, 6, 6, 6]);
    expect(split.has(Date.parse('2026-12-17T05:00:00Z'))).toBe(true);
    expect(split.has(Date.parse('2026-12-17T06:00:00Z'))).toBe(false);
  });
  it('skips missing values', () => {
    expect(gridHours([{ validTime: '2026-12-17T00:00:00+00:00/PT1H', value: null }], 'hold').size).toBe(0);
    expect(gridHours(undefined, 'hold').size).toBe(0);
  });
});

describe('daysFromHours', () => {
  // 72 hours from midnight Dec 17 in Chicago (06:00 UTC); the temperature equals the local hour
  const start = Date.parse('2026-12-17T06:00:00Z');
  const rain: Record<string, number> = {
    '2026-12-18T02:00:00Z': 1, // 8 PM Dec 17
    '2026-12-18T12:00:00Z': 2, // 6 AM Dec 18, still Dec 17's 7-to-7 day
    '2026-12-18T13:00:00Z': 4, // 7 AM Dec 18, Dec 18's day
  };
  const hours: HourWx[] = Array.from({ length: 72 }, (_, i) => {
    const h = emptyHour(new Date(start + i * 3_600_000));
    h.tempC = i % 24;
    const mm = rain[h.time.toISOString().replace('.000', '')] ?? 0;
    h.precipMm = mm;
    h.condition = mm ? 'rain' : 'clear';
    return h;
  });
  const days = daysFromHours(hours, CHICAGO);

  it('makes a day for each date with enough hours', () => {
    expect(days.map((d) => d.date)).toEqual(['2026-12-17', '2026-12-18', '2026-12-19']);
  });
  it('takes the high from 7 AM to 7 PM and the low from the night after', () => {
    expect(days[0].hiC).toBe(18);
    expect(days[0].loC).toBe(0);
  });
  it('totals rain from 7 AM to 7 AM', () => {
    expect(days[0].precipMm).toBe(3);
    expect(days[1].precipMm).toBe(4);
  });
  it('leaves out values the hours don’t cover', () => {
    // the data ends at 11 PM Dec 19: no full night, no full 7-to-7 day
    expect(days[2].hiC).toBe(18);
    expect(days[2].loC).toBeNull();
    expect(days[2].precipMm).toBeNull();
  });
  it('doesn’t call a day rainy for two wet hours', () => {
    expect(days[0].condition).toBe('clear');
  });
});

describe('a day\u2019s sky from its hours', () => {
  it('doesn\u2019t call a day snowy when the hours give snow only a 10% chance', () => {
    const start = Date.parse('2026-12-24T13:00:00Z'); // 7 AM Central
    const hours = Array.from({ length: 24 }, (_, i) => ({
      ...emptyHour(new Date(start + i * 3_600_000)),
      tempC: -2,
      precipMm: 1,
      condition: (i < 9 ? 'heavy-snow' : 'cloudy') as HourWx['condition'],
      precipChance: 10,
    }));
    expect(daysFromHours(hours, 'America/Chicago')[0].condition).toBe('cloudy');
    const likely = hours.map((h) => ({ ...h, precipChance: 70 }));
    expect(daysFromHours(likely, 'America/Chicago')[0].condition).toBe('heavy-snow');
  });
});

describe('the daytime and the night apart', () => {
  // 7 AM Dec 24 to 7 AM Dec 25 Central: sunny all day, storms from 8 to 11 PM
  const start = Date.parse('2026-12-24T13:00:00Z');
  const hours = Array.from({ length: 24 }, (_, i) => ({
    ...emptyHour(new Date(start + i * 3_600_000)),
    tempC: 20,
    condition: (i >= 13 && i < 16 ? 'thunderstorms' : i < 12 ? 'clear' : 'partly-cloudy') as HourWx['condition'],
    precipChance: i >= 13 && i < 16 ? 70 : 5,
  }));
  const [day] = daysFromHours(hours, 'America/Chicago');

  it('keeps a sunny day sunny when the storms come after dark', () => {
    expect(day.daytime).toEqual({ condition: 'clear', precipChance: 5 });
    expect(day.night).toEqual({ condition: 'thunderstorms', precipChance: 70 });
  });
  it('still calls the whole day stormy', () => {
    expect(day.condition).toBe('thunderstorms');
  });
  it('leaves out a half with too few hours', () => {
    const [short] = daysFromHours(hours.slice(0, 16), 'America/Chicago');
    expect(short.daytime?.condition).toBe('clear');
    expect(short.night).toBeNull();
  });
});

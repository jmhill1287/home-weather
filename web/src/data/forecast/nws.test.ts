import { describe, expect, it } from 'vitest';
import { parseForecast, parseGrid } from '../nws';
import forecastJson from './fixtures/nws-forecast.json';
import gridJson from './fixtures/nws-grid.json';
import hourlyJson from './fixtures/nws-hourly.json';
import { cardinalDegrees, fromNws, windTextKmh } from './nws';

const CHICAGO = 'America/Chicago';
const fToC = (f: number) => ((f - 32) * 5) / 9;

describe('wind text', () => {
  it('takes the higher speed, in km/h', () => {
    expect(windTextKmh('3 to 7 mph')).toBeCloseTo(7 * 1.609344);
    expect(windTextKmh('0 mph')).toBe(0);
    expect(windTextKmh('Calm')).toBe(0);
    expect(windTextKmh('')).toBeNull();
  });
  it('turns compass points into degrees', () => {
    expect(cardinalDegrees('NW')).toBe(315);
    expect(cardinalDegrees('SSE')).toBe(157.5);
    expect(cardinalDegrees('')).toBeNull();
  });
});

describe('fromNws with saved responses (Norman, OK, Dec 17 2026)', () => {
  const daily = parseForecast(forecastJson as any);
  const hourly = parseForecast(hourlyJson as any);
  const grid = parseGrid(gridJson as any);
  const nws = fromNws({ daily, hourly, grid, timeZone: CHICAGO, fetched: new Date('2026-12-17T13:30:00Z') })!;

  it('pairs each day with the night after it', () => {
    const first = daily.periods[0];
    const today = nws.daily[0];
    expect(today.date).toBe('2026-12-17');
    expect(today.hiC).toBeCloseTo(fToC(first.tempF));
    expect(today.loC).toBeCloseTo(fToC(daily.periods[1].tempF));
    expect(today.text).toMatch(/^Today: .*\nTonight: /);
    // 14 periods make 7 days, each with a high and a low
    expect(nws.daily).toHaveLength(7);
    expect(nws.daily.every((d) => d.hiC != null && d.loC != null)).toBe(true);
  });

  it('adds rain, snow and ice amounts from the grid', () => {
    // a dry week: amounts are zero, not missing, while the grid covers the day
    expect(nws.daily[0].precipMm).toBe(0);
    expect(nws.daily[0].snowCm).toBe(0);
  });

  it('builds hours from the hourly forecast and the grid', () => {
    expect(nws.hourly).toHaveLength(60);
    const h = nws.hourly[0];
    const p = hourly.periods[0];
    expect(h.time).toEqual(p.start);
    expect(h.tempC).toBeCloseTo(fToC(p.tempF));
    expect(h.windDir).toBe(cardinalDegrees(p.windDirection));
    expect(h.gustKmh).not.toBeNull();
    expect(h.condition).not.toBeNull();
  });

  it('records when NWS updated it', () => {
    expect(nws.issued).toEqual(daily.updated);
  });
});

describe('a forecast fetched after midnight', () => {
  const period = (name: string, start: string, end: string, isDaytime: boolean, temperature: number) => ({
    name,
    startTime: start,
    endTime: end,
    isDaytime,
    temperature,
    probabilityOfPrecipitation: { value: 20 },
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: 'https://api.weather.gov/icons/land/night/skc?size=medium',
    shortForecast: 'Clear',
    detailedForecast: 'Clear.',
  });
  const daily = parseForecast({
    properties: {
      updateTime: '2026-12-18T06:00:00+00:00',
      periods: [
        period('Overnight', '2026-12-18T01:00:00-06:00', '2026-12-18T06:00:00-06:00', false, 30),
        period('Friday', '2026-12-18T06:00:00-06:00', '2026-12-18T18:00:00-06:00', true, 55),
        period('Friday Night', '2026-12-18T18:00:00-06:00', '2026-12-19T06:00:00-06:00', false, 33),
      ],
    },
  });
  const nws = fromNws({ daily, hourly: undefined, grid: undefined, timeZone: CHICAGO, fetched: new Date() })!;

  it('gives the overnight low to the evening before', () => {
    expect(nws.daily.map((d) => d.date)).toEqual(['2026-12-17', '2026-12-18']);
    expect(nws.daily[0].hiC).toBeNull();
    expect(nws.daily[0].loC).toBeCloseTo(fToC(30));
    expect(nws.daily[1].hiC).toBeCloseTo(fToC(55));
    expect(nws.daily[1].loC).toBeCloseTo(fToC(33));
  });

  it('has only a night for the evening before', () => {
    expect(nws.daily[0].daytime).toBeNull();
    expect(nws.daily[0].night).toEqual({ condition: 'clear', precipChance: 20 });
    expect(nws.daily[1].daytime).toEqual({ condition: 'clear', precipChance: 20 });
  });
});

describe('a sunny day with storms at night', () => {
  const daily = parseForecast({
    properties: {
      updateTime: '2026-06-18T11:00:00+00:00',
      periods: [
        {
          name: 'Thursday',
          startTime: '2026-06-18T06:00:00-05:00',
          endTime: '2026-06-18T18:00:00-05:00',
          isDaytime: true,
          temperature: 91,
          probabilityOfPrecipitation: { value: 10 },
          windSpeed: '5 mph',
          windDirection: 'S',
          icon: 'https://api.weather.gov/icons/land/day/few?size=medium',
          shortForecast: 'Sunny',
          detailedForecast: 'Sunny.',
        },
        {
          name: 'Thursday Night',
          startTime: '2026-06-18T18:00:00-05:00',
          endTime: '2026-06-19T06:00:00-05:00',
          isDaytime: false,
          temperature: 70,
          probabilityOfPrecipitation: { value: 60 },
          windSpeed: '10 mph',
          windDirection: 'SW',
          icon: 'https://api.weather.gov/icons/land/night/tsra,60?size=medium',
          shortForecast: 'Showers And Thunderstorms Likely',
          detailedForecast: 'Showers and thunderstorms likely.',
        },
      ],
    },
  });
  const [day] = fromNws({ daily, hourly: undefined, grid: undefined, timeZone: CHICAGO, fetched: new Date() })!.daily;

  it('keeps each half its own sky and chance', () => {
    expect(day.daytime).toEqual({ condition: 'clear', precipChance: 10 });
    expect(day.night).toEqual({ condition: 'thunderstorms', precipChance: 60 });
    expect(day.condition).toBe('thunderstorms');
  });
});

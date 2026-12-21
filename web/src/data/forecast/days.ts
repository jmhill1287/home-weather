// Local dates and hours at the place, and forecast days built from hourly data. Every
// source that only gives hours (Open-Meteo's models, NWS gridpoint amounts) goes through
// `daysFromHours`, so their highs, lows and totals cover the same hours as everyone else's.
import { isPrecipitating, summarize, type Condition } from './conditions';
import { emptyDay, type DayWx, type HalfDay, type HourWx } from './types';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The local date (YYYY-MM-DD) and hour (0–23) of a moment, at a place. */
export function localParts(at: Date, timeZone: string): { date: string; hour: number } {
  const parts = formatter(timeZone).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

export const localDate = (at: Date, timeZone: string) => localParts(at, timeZone).date;

/** The forecast day an hour belongs to, when days run 7 AM to 7 AM: 3 AM Friday is Thursday's. */
export function forecastDate(at: Date, timeZone: string) {
  const { date, hour } = localParts(at, timeZone);
  return hour >= 7 ? date : addDays(date, -1);
}

/** YYYY-MM-DD plus or minus whole days */
export function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const values = (hours: HourWx[], pick: (h: HourWx) => number | null) =>
  hours.map(pick).filter((v): v is number => v != null);

const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
const min = (xs: number[]) => (xs.length ? Math.min(...xs) : null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * An hour's sky for the day's summary. A model's own run can show snow that its ensemble
 * gives a 10% chance (seen on Open-Meteo's day 8), so an hour under NWS's lowest "slight
 * chance" (20%) counts as cloudy rather than wet.
 */
const skyOf = (h: HourWx): Condition | null =>
  isPrecipitating(h.condition) && h.precipChance != null && h.precipChance < 20 ? 'cloudy' : h.condition;

/** The sky and highest chance over part of a day, or null when too few hours cover it. */
function half(hours: HourWx[]): HalfDay | null {
  if (hours.length < HALF_HOURS) return null;
  return { condition: summarize(hours.map(skyOf)), precipChance: max(values(hours, (h) => h.precipChance)) };
}

// how many hours a window needs before its high, low or total means anything
const HI_HOURS = 9; // of 12 (7 AM to 7 PM)
const LO_HOURS = 10; // of 13 (7 PM to 8 AM)
const TOTAL_HOURS = 18; // of 24 (7 AM to 7 AM)
const CHANCE_HOURS = 6;
const HALF_HOURS = 6; // of 12, for the daytime's or the night's sky

/**
 * Days from hourly data:
 *   high:   7 AM to 7 PM
 *   low:    7 PM to 8 AM the next morning (the night after the day)
 *   chance, totals, gusts, sky: 7 AM to 7 AM the next morning
 *   daytime and night skies: 7 AM to 7 PM, and 7 PM to 7 AM
 * A day whose hours are too incomplete for a value gets null for it.
 */
export function daysFromHours(hours: HourWx[], timeZone: string): DayWx[] {
  const day = new Map<string, HourWx[]>();
  const night = new Map<string, HourWx[]>();
  const full = new Map<string, HourWx[]>();
  const late = new Map<string, HourWx[]>();
  const push = (m: Map<string, HourWx[]>, key: string, h: HourWx) => {
    const list = m.get(key);
    if (list) list.push(h);
    else m.set(key, [h]);
  };

  for (const h of hours) {
    const { date, hour } = localParts(h.time, timeZone);
    if (hour >= 7 && hour < 19) push(day, date, h);
    if (hour >= 19) push(night, date, h);
    if (hour < 8) push(night, addDays(date, -1), h);
    push(full, forecastDate(h.time, timeZone), h);
    if (hour >= 19 || hour < 7) push(late, forecastDate(h.time, timeZone), h);
  }

  const dates = [...new Set([...day.keys(), ...night.keys()])].sort();
  const result: DayWx[] = [];
  for (const date of dates) {
    const d = day.get(date) ?? [];
    const n = night.get(date) ?? [];
    const f = full.get(date) ?? [];
    const hiTemps = values(d, (h) => h.tempC);
    const loTemps = values(n, (h) => h.tempC);
    const chances = values(f, (h) => h.precipChance);
    const rain = values(f, (h) => h.precipMm);
    const snow = values(f, (h) => h.snowCm);
    const ice = values(f, (h) => h.iceMm);

    const out = emptyDay(date);
    out.hiC = hiTemps.length >= HI_HOURS ? max(hiTemps) : null;
    out.loC = loTemps.length >= LO_HOURS ? min(loTemps) : null;
    out.precipChance = chances.length >= CHANCE_HOURS ? max(chances) : null;
    out.precipMm = rain.length >= TOTAL_HOURS ? sum(rain) : null;
    out.snowCm = snow.length >= TOTAL_HOURS ? sum(snow) : null;
    out.iceMm = ice.length >= TOTAL_HOURS ? sum(ice) : null;
    out.windKmh = max(values(d, (h) => h.windKmh));
    out.gustKmh = max(values(f, (h) => h.gustKmh));
    out.uvIndex = max(values(d, (h) => h.uvIndex));
    out.condition = f.length >= CHANCE_HOURS ? summarize(f.map(skyOf)) : null;
    out.daytime = half(d);
    out.night = half(late.get(date) ?? []);
    if (out.hiC != null || out.loC != null || out.precipMm != null) result.push(out);
  }
  return result;
}

// ── NWS gridpoint layers ──────────────────────────────────────────────────

/** ISO 8601 duration like PT6H, P1DT18H or PT30M, in hours. */
export function durationHours(iso: string): number {
  const m = iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
  if (!m) return 1;
  return Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 60;
}

export interface GridValue {
  /** "2026-12-17T06:00:00+00:00/PT6H" */
  validTime: string;
  value: number | null;
}

/**
 * Spread an NWS gridpoint layer over the hours it covers, keyed by the hour's start (ms).
 *   hold:  each hour gets the value (temperature, gusts, sky cover)
 *   split: the value is divided evenly across the hours (rain and snow amounts)
 */
export function gridHours(values: GridValue[] | undefined, mode: 'hold' | 'split'): Map<number, number> {
  const out = new Map<number, number>();
  if (!values) return out;
  for (const { validTime, value } of values) {
    if (value == null) continue;
    const [start, duration] = validTime.split('/');
    const t0 = Date.parse(start);
    const n = Math.max(1, Math.round(durationHours(duration)));
    for (let i = 0; i < n; i++) out.set(t0 + i * 3_600_000, mode === 'split' ? value / n : value);
  }
  return out;
}

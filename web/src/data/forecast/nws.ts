// NWS forecasts in the shared shape. Days come from the 12-hour text forecast (what a
// forecaster wrote); hours from the hourly forecast; rain, snow and ice amounts, gusts and
// sky cover from the gridpoint layers, which the text forecasts leave out.
import type { Forecast, GridData, Period } from '../nws';
import { dayNightCondition, fromNwsIcon } from './conditions';
import { addDays, daysFromHours, localParts } from './days';
import { emptyDay, emptyHour, type DayWx, type HourWx, type SourceForecast } from './types';

const fToC = (f: number) => ((f - 32) * 5) / 9;
const CARDINAL = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** "3 to 7 mph" → the higher speed in km/h; "0 mph" or "Calm" → 0 */
export function windTextKmh(text: string): number | null {
  const speeds = [...text.matchAll(/\d+/g)].map((m) => Number(m[0]));
  if (!speeds.length) return /calm/i.test(text) ? 0 : null;
  const top = Math.max(...speeds);
  if (/km\/h/i.test(text)) return top;
  if (/\bkt\b|knot/i.test(text)) return top * 1.852;
  return top * 1.609344;
}

/** "NW" → 315 */
export function cardinalDegrees(direction: string): number | null {
  const i = CARDINAL.indexOf(direction.trim().toUpperCase());
  return i < 0 ? null : i * 22.5;
}

function hourFromPeriod(p: Period, grid: GridData | undefined): HourWx {
  const h = emptyHour(p.start);
  const t = p.start.getTime();
  h.tempC = fToC(p.tempF);
  h.dewpointC = p.dewpointC;
  h.humidity = p.humidity;
  h.precipChance = p.precipChance;
  h.windKmh = windTextKmh(p.wind);
  h.windDir = cardinalDegrees(p.windDirection);
  h.condition = fromNwsIcon(p.icon);
  h.isDay = p.isDaytime;
  if (grid) {
    h.precipMm = grid.precipMm.get(t) ?? null;
    h.snowCm = grid.snowCm.get(t) ?? null;
    h.iceMm = grid.iceMm.get(t) ?? null;
    h.feelsLikeC = grid.feelsLikeC.get(t) ?? null;
    h.gustKmh = grid.gustKmh.get(t) ?? null;
    h.cloudCover = grid.skyCover.get(t) ?? null;
  }
  return h;
}

/** Hours holding only the gridpoint amounts, for every hour the grid covers (about a week). */
function gridOnlyHours(grid: GridData): HourWx[] {
  const times = new Set([...grid.precipMm.keys(), ...grid.snowCm.keys(), ...grid.iceMm.keys(), ...grid.gustKmh.keys()]);
  return [...times]
    .sort((a, b) => a - b)
    .map((t) => {
      const h = emptyHour(new Date(t));
      h.precipMm = grid.precipMm.get(t) ?? null;
      h.snowCm = grid.snowCm.get(t) ?? null;
      h.iceMm = grid.iceMm.get(t) ?? null;
      h.gustKmh = grid.gustKmh.get(t) ?? null;
      return h;
    });
}

const maxOf = (...xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? Math.max(...v) : null;
};

/** Pair each day's period with the night after it. */
function daysFromPeriods(periods: Period[], timeZone: string): DayWx[] {
  const byDate = new Map<string, { day?: Period; night?: Period }>();
  for (const p of periods) {
    // an "Overnight" period that starts after midnight belongs to the evening before
    const { date, hour } = localParts(p.start, timeZone);
    const key = !p.isDaytime && hour < 12 ? addDays(date, -1) : date;
    const entry = byDate.get(key) ?? {};
    if (p.isDaytime) entry.day = p;
    else entry.night = p;
    byDate.set(key, entry);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { day, night }]) => {
      const d = emptyDay(date);
      d.hiC = day ? fToC(day.tempF) : null;
      d.loC = night ? fToC(night.tempF) : null;
      d.precipChance = maxOf(day?.precipChance, night?.precipChance);
      d.windKmh = maxOf(day && windTextKmh(day.wind), night && windTextKmh(night.wind));
      d.daytime = day ? { condition: fromNwsIcon(day.icon), precipChance: day.precipChance } : null;
      d.night = night ? { condition: fromNwsIcon(night.icon), precipChance: night.precipChance } : null;
      d.condition = dayNightCondition(d.daytime?.condition ?? null, d.night?.condition ?? null);
      d.text = [day, night]
        .filter((p): p is Period => !!p)
        .map((p) => `${p.name}: ${p.detailed}`)
        .join('\n');
      return d;
    });
}

interface Input {
  /** the 12-hour forecast (forecastUrl) */
  daily: Forecast | undefined;
  /** the hourly forecast (hourlyUrl) */
  hourly: Forecast | undefined;
  grid: GridData | undefined;
  timeZone: string;
  fetched: Date;
}

export function fromNws({ daily, hourly, grid, timeZone, fetched }: Input): SourceForecast | null {
  if (!daily && !hourly) return null;
  const days = daily ? daysFromPeriods(daily.periods, timeZone) : [];
  if (grid) {
    const amounts = new Map(daysFromHours(gridOnlyHours(grid), timeZone).map((d) => [d.date, d]));
    for (const d of days) {
      const a = amounts.get(d.date);
      if (!a) continue;
      d.precipMm = a.precipMm;
      d.snowCm = a.snowCm;
      d.iceMm = a.iceMm;
      d.gustKmh = a.gustKmh;
    }
  }
  return {
    source: 'nws',
    issued: daily?.updated ?? hourly?.updated ?? null,
    fetched,
    timeZone,
    current: null,
    hourly: (hourly?.periods ?? []).map((p) => hourFromPeriod(p, grid)),
    daily: days,
    minutely: [],
  };
}

// Google Weather API, as the home server gathers it with unitsSystem=METRIC: current
// conditions, 48 hours and 10 days. Google's days run 7 AM to 7 AM, with a daytime
// (7 AM–7 PM) and a nighttime (7 PM–7 AM) half, the same split as NWS's.
// Checked against a live response on 2026-12-17.
//
// `qpf` is all precipitation as liquid; `snowQpf` is the snow itself (depth, not melted).
import { dayNightCondition, fromGoogleType } from './conditions';
import { emptyDay, emptyHour, type CurrentWx, type DayWx, type HourWx, type SourceForecast } from './types';

interface Temp {
  degrees?: number;
  unit?: string;
}
interface Speed {
  value?: number;
  unit?: string;
}
interface Amount {
  quantity?: number;
  unit?: string;
}
interface Precipitation {
  probability?: { percent?: number; type?: string };
  qpf?: Amount;
  snowQpf?: Amount;
}
interface Wind {
  direction?: { degrees?: number };
  speed?: Speed;
  gust?: Speed;
}
interface WeatherCondition {
  type?: string;
  description?: { text?: string };
}
interface Common {
  isDaytime?: boolean;
  weatherCondition?: WeatherCondition;
  temperature?: Temp;
  feelsLikeTemperature?: Temp;
  dewPoint?: Temp;
  relativeHumidity?: number;
  uvIndex?: number;
  precipitation?: Precipitation;
  airPressure?: { meanSeaLevelMillibars?: number };
  wind?: Wind;
  visibility?: { distance?: number; unit?: string };
  iceThickness?: { thickness?: number; unit?: string };
  cloudCover?: number;
}
interface Hour extends Common {
  interval: { startTime: string };
}
interface Current extends Common {
  currentTime: string;
}
interface Half {
  weatherCondition?: WeatherCondition;
  precipitation?: Precipitation;
  wind?: Wind;
  uvIndex?: number;
  iceThickness?: { thickness?: number; unit?: string };
}
interface Day {
  displayDate: { year: number; month: number; day: number };
  maxTemperature?: Temp;
  minTemperature?: Temp;
  daytimeForecast?: Half;
  nighttimeForecast?: Half;
  sunEvents?: { sunriseTime?: string; sunsetTime?: string };
}

export interface GoogleJson {
  timeZone: string | null;
  current: Current | null;
  hours: Hour[];
  days: Day[];
}

const tempC = (t: Temp | undefined) => {
  if (t?.degrees == null) return null;
  return t.unit === 'FAHRENHEIT' ? ((t.degrees - 32) * 5) / 9 : t.degrees;
};
const kmh = (s: Speed | undefined) => {
  if (s?.value == null) return null;
  return s.unit === 'MILES_PER_HOUR' ? s.value * 1.609344 : s.value;
};
const mm = (a: { quantity?: number; thickness?: number; unit?: string } | undefined) => {
  const v = a?.quantity ?? a?.thickness;
  if (v == null) return null;
  return a!.unit === 'INCHES' ? v * 25.4 : v;
};
const cm = (a: Amount | undefined) => {
  const v = mm(a);
  return v == null ? null : v / 10;
};
const num = (v: number | undefined) => v ?? null;
const date = (s: string | undefined) => (s ? new Date(s) : null);

function hourOf(x: Hour): HourWx {
  const h = emptyHour(new Date(x.interval.startTime));
  h.tempC = tempC(x.temperature);
  h.feelsLikeC = tempC(x.feelsLikeTemperature);
  h.dewpointC = tempC(x.dewPoint);
  h.humidity = num(x.relativeHumidity);
  h.precipChance = num(x.precipitation?.probability?.percent);
  h.precipMm = mm(x.precipitation?.qpf);
  h.snowCm = cm(x.precipitation?.snowQpf);
  h.iceMm = mm(x.iceThickness);
  h.windKmh = kmh(x.wind?.speed);
  h.gustKmh = kmh(x.wind?.gust);
  h.windDir = num(x.wind?.direction?.degrees);
  h.cloudCover = num(x.cloudCover);
  h.uvIndex = num(x.uvIndex);
  h.condition = fromGoogleType(x.weatherCondition?.type);
  h.isDay = x.isDaytime ?? null;
  return h;
}

const maxOf = (...xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? Math.max(...v) : null;
};
const sumOf = (...xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
};

function dayOf(x: Day): DayWx {
  const { year, month, day } = x.displayDate;
  const d = emptyDay(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  const dt = x.daytimeForecast;
  const nt = x.nighttimeForecast;
  d.hiC = tempC(x.maxTemperature);
  d.loC = tempC(x.minTemperature);
  d.precipChance = maxOf(num(dt?.precipitation?.probability?.percent), num(nt?.precipitation?.probability?.percent));
  d.precipMm = sumOf(mm(dt?.precipitation?.qpf), mm(nt?.precipitation?.qpf));
  d.snowCm = sumOf(cm(dt?.precipitation?.snowQpf), cm(nt?.precipitation?.snowQpf));
  d.iceMm = sumOf(mm(dt?.iceThickness), mm(nt?.iceThickness));
  d.windKmh = maxOf(kmh(dt?.wind?.speed), kmh(nt?.wind?.speed));
  d.gustKmh = maxOf(kmh(dt?.wind?.gust), kmh(nt?.wind?.gust));
  d.uvIndex = num(dt?.uvIndex);
  if (dt) d.daytime = { condition: fromGoogleType(dt.weatherCondition?.type), precipChance: num(dt.precipitation?.probability?.percent) };
  if (nt) d.night = { condition: fromGoogleType(nt.weatherCondition?.type), precipChance: num(nt.precipitation?.probability?.percent) };
  d.condition = dayNightCondition(d.daytime?.condition ?? null, d.night?.condition ?? null);
  d.sunrise = date(x.sunEvents?.sunriseTime);
  d.sunset = date(x.sunEvents?.sunsetTime);
  d.text = dt?.weatherCondition?.description?.text ?? null;
  return d;
}

function currentOf(x: Current | null): CurrentWx | null {
  if (!x) return null;
  const vis = x.visibility;
  return {
    time: new Date(x.currentTime),
    tempC: tempC(x.temperature),
    feelsLikeC: tempC(x.feelsLikeTemperature),
    dewpointC: tempC(x.dewPoint),
    humidity: num(x.relativeHumidity),
    windKmh: kmh(x.wind?.speed),
    gustKmh: kmh(x.wind?.gust),
    windDir: num(x.wind?.direction?.degrees),
    pressureHpa: num(x.airPressure?.meanSeaLevelMillibars),
    visibilityKm: vis?.distance == null ? null : vis.unit === 'MILES' ? vis.distance * 1.609344 : vis.distance,
    uvIndex: num(x.uvIndex),
    condition: fromGoogleType(x.weatherCondition?.type),
    isDay: x.isDaytime ?? null,
  };
}

export function fromGoogle(json: GoogleJson, fetched: Date): SourceForecast {
  return {
    source: 'google',
    issued: null,
    fetched,
    timeZone: json.timeZone ?? 'UTC',
    current: currentOf(json.current),
    hourly: json.hours.map(hourOf),
    daily: json.days.map(dayOf),
    minutely: [],
  };
}

// api.weather.gov client. Every endpoint used here allows CORS, so the browser calls it directly.
import type { Geometry } from '../lib/geo';
import { gridHours } from './forecast/days';
import { getJson } from './http';

const API = 'https://api.weather.gov';

type Quantity = { value: number | null; unitCode?: string };
const tail = (url: string) => url.split('/').pop() ?? '';

// ── points ─────────────────────────────────────────────────────────────────

export interface PointInfo {
  wfo: string;
  forecastUrl: string;
  hourlyUrl: string;
  /** raw gridpoint layers: rain and snow amounts, gusts, sky cover */
  gridUrl: string;
  stationsUrl: string;
  forecastZone: string;
  countyZone: string;
  timeZone: string;
  radarStation: string;
  city: string;
  state: string;
}

export async function getPoint(lat: number, lon: number): Promise<PointInfo> {
  const { properties: p } = await getJson<{ properties: any }>(`${API}/points/${lat},${lon}`);
  return {
    wfo: p.gridId,
    forecastUrl: p.forecast,
    hourlyUrl: p.forecastHourly,
    gridUrl: p.forecastGridData,
    stationsUrl: p.observationStations,
    forecastZone: tail(p.forecastZone),
    countyZone: tail(p.county),
    timeZone: p.timeZone,
    radarStation: p.radarStation,
    city: p.relativeLocation?.properties?.city ?? '',
    state: p.relativeLocation?.properties?.state ?? '',
  };
}

// ── observations ───────────────────────────────────────────────────────────

export interface Observation {
  stationId: string;
  stationName: string;
  time: Date;
  description: string;
  tempC: number | null;
  dewpointC: number | null;
  feelsLikeC: number | null;
  humidity: number | null;
  windKmh: number | null;
  windDir: number | null;
  gustKmh: number | null;
  pressurePa: number | null;
  visibilityM: number | null;
  /** NWS icon URL for the sky and weather, when the station reports one */
  icon: string | null;
}

const MAX_OBSERVATION_AGE_MS = 2 * 60 * 60 * 1000;

/** Latest observation from the nearest station that has a recent temperature. */
export async function getObservation(stationsUrl: string): Promise<Observation> {
  const stations = await getJson<{ features: { properties: { stationIdentifier: string; name: string } }[] }>(
    `${stationsUrl}?limit=4`,
  );
  let fallback: Observation | null = null;
  for (const station of stations.features) {
    const { stationIdentifier: id, name } = station.properties;
    let p: any;
    try {
      ({ properties: p } = await getJson<{ properties: any }>(`${API}/stations/${id}/observations/latest`));
    } catch {
      continue;
    }
    const v = (q: Quantity | undefined) => q?.value ?? null;
    const obs: Observation = {
      stationId: id,
      stationName: name,
      time: new Date(p.timestamp),
      description: p.textDescription ?? '',
      tempC: v(p.temperature),
      dewpointC: v(p.dewpoint),
      feelsLikeC: v(p.heatIndex) ?? v(p.windChill),
      humidity: v(p.relativeHumidity),
      windKmh: v(p.windSpeed),
      windDir: v(p.windDirection),
      gustKmh: v(p.windGust),
      pressurePa: v(p.barometricPressure) ?? v(p.seaLevelPressure),
      visibilityM: v(p.visibility),
      icon: p.icon ?? null,
    };
    if (obs.tempC == null) continue;
    if (Date.now() - obs.time.getTime() < MAX_OBSERVATION_AGE_MS) return obs;
    fallback ??= obs;
  }
  if (fallback) return fallback;
  throw new Error('No nearby station has reported a temperature in the last 2 hours');
}

export interface PressureTrend {
  /** change in hPa, latest minus the reading about 3 hours before it */
  changeHpa: number;
  hours: number;
}

/** How the station's pressure has changed over about 3 hours, from its recent observations. */
export async function getPressureTrend(stationId: string): Promise<PressureTrend | null> {
  const start = new Date(Date.now() - 4 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const json = await getJson<{ features: { properties: any }[] }>(
    `${API}/stations/${stationId}/observations?start=${start}`,
  );
  const rows = json.features
    .map(({ properties: p }) => ({
      t: Date.parse(p.timestamp),
      station: (p.barometricPressure?.value ?? null) as number | null,
      sea: (p.seaLevelPressure?.value ?? null) as number | null,
    }))
    .sort((a, b) => b.t - a.t);
  // compare the same kind of pressure: station pressure if both have it, else sea level
  for (const kind of ['station', 'sea'] as const) {
    const have = rows.filter((r) => r[kind] != null);
    const latest = have[0];
    if (!latest) continue;
    const target = latest.t - 3 * 3_600_000;
    const before = have
      .filter((r) => Math.abs(r.t - target) <= 45 * 60_000)
      .sort((a, b) => Math.abs(a.t - target) - Math.abs(b.t - target))[0];
    if (before) return { changeHpa: (latest[kind]! - before[kind]!) / 100, hours: (latest.t - before.t) / 3_600_000 };
  }
  return null;
}

// ── forecasts ──────────────────────────────────────────────────────────────

export interface Period {
  name: string;
  start: Date;
  end: Date;
  /** the start's date at the place (NWS times carry the local offset), YYYY-MM-DD */
  localDate: string;
  isDaytime: boolean;
  tempF: number;
  precipChance: number | null;
  wind: string;
  windDirection: string;
  /** NWS icon URL; it encodes the condition, e.g. …/day/tsra_sct,40 */
  icon: string;
  short: string;
  detailed: string;
  /** hourly periods only */
  dewpointC: number | null;
  humidity: number | null;
}

export interface Forecast {
  updated: Date;
  periods: Period[];
}

export function parseForecast(json: { properties: any }): Forecast {
  const p = json.properties;
  return {
    updated: new Date(p.updateTime ?? p.generatedAt),
    periods: p.periods.map(
      (x: any): Period => ({
        name: x.name,
        start: new Date(x.startTime),
        end: new Date(x.endTime),
        localDate: String(x.startTime).slice(0, 10),
        isDaytime: x.isDaytime,
        tempF: x.temperature,
        precipChance: x.probabilityOfPrecipitation?.value ?? null,
        wind: x.windSpeed ?? '',
        windDirection: x.windDirection ?? '',
        icon: x.icon ?? '',
        short: x.shortForecast ?? '',
        detailed: x.detailedForecast ?? '',
        dewpointC: x.dewpoint?.value ?? null,
        humidity: x.relativeHumidity?.value ?? null,
      }),
    ),
  };
}

export async function getForecast(url: string): Promise<Forecast> {
  return parseForecast(await getJson<{ properties: any }>(url));
}

// ── gridpoint layers (amounts the text forecasts don't give) ──────────────

export interface GridData {
  updated: Date;
  /** keyed by the start of each hour (ms) */
  precipMm: Map<number, number>;
  snowCm: Map<number, number>;
  iceMm: Map<number, number>;
  feelsLikeC: Map<number, number>;
  gustKmh: Map<number, number>;
  skyCover: Map<number, number>;
}

export function parseGrid(json: { properties: any }): GridData {
  const p = json.properties;
  return {
    updated: new Date(p.updateTime),
    precipMm: gridHours(p.quantitativePrecipitation?.values, 'split'),
    // NWS gives snowfall in mm of snow
    snowCm: new Map([...gridHours(p.snowfallAmount?.values, 'split')].map(([t, mm]) => [t, mm / 10])),
    iceMm: gridHours(p.iceAccumulation?.values, 'split'),
    feelsLikeC: gridHours(p.apparentTemperature?.values, 'hold'),
    gustKmh: gridHours(p.windGust?.values, 'hold'),
    skyCover: gridHours(p.skyCover?.values, 'hold'),
  };
}

export async function getGrid(url: string): Promise<GridData> {
  return parseGrid(await getJson<{ properties: any }>(url));
}

// ── alerts ─────────────────────────────────────────────────────────────────

export interface Alert {
  id: string;
  event: string;
  headline: string;
  nwsHeadline: string;
  severity: string;
  urgency: string;
  sent: Date;
  onset: Date | null;
  expires: Date;
  ends: Date | null;
  sender: string;
  areaDesc: string;
  description: string;
  instruction: string;
  parameters: Record<string, string[]>;
  /** storm-based warnings have a polygon; zone-based alerts don't */
  geometry: Geometry | null;
}

export interface Alerts {
  updated: Date;
  alerts: Alert[];
}

export function parseAlerts(json: { updated?: string; features: { properties: any; geometry?: Geometry | null }[] }): Alerts {
  return {
    updated: json.updated ? new Date(json.updated) : new Date(),
    alerts: json.features
      .map(({ properties: p, geometry }): Alert => ({
        geometry: geometry ?? null,
        id: p.id,
        event: p.event,
        headline: p.headline ?? '',
        nwsHeadline: p.parameters?.NWSheadline?.[0] ?? '',
        severity: p.severity,
        urgency: p.urgency,
        sent: new Date(p.sent),
        onset: p.onset ? new Date(p.onset) : null,
        expires: new Date(p.expires),
        ends: p.ends ? new Date(p.ends) : null,
        sender: p.senderName ?? '',
        areaDesc: p.areaDesc ?? '',
        description: p.description ?? '',
        instruction: p.instruction ?? '',
        parameters: p.parameters ?? {},
      }))
      // NWS keeps cancellations listed until they expire
      .filter((a) => a.event && !/cancel/i.test(a.headline)),
  };
}

export async function getAlerts(lat: number, lon: number): Promise<Alerts> {
  return parseAlerts(await getJson(`${API}/alerts/active?point=${lat},${lon}`));
}

/** Storm-based (polygon) warnings, nationwide. Small enough to poll every minute. */
export const WARNING_EVENTS = [
  'Tornado Warning',
  'Severe Thunderstorm Warning',
  'Flash Flood Warning',
  'Extreme Wind Warning',
  'Snow Squall Warning',
  'Dust Storm Warning',
  'Special Marine Warning',
];

export async function getWarnings(): Promise<Alerts> {
  const events = WARNING_EVENTS.map(encodeURIComponent).join(',');
  return parseAlerts(await getJson(`${API}/alerts/active?status=actual&event=${events}`));
}

// ── forecast office text (Hazardous Weather Outlook, else Area Forecast Discussion) ──

export interface OfficeText {
  kind: 'HWO' | 'AFD';
  title: string;
  issued: Date;
  office: string;
  summaryTitle: string;
  summary: string;
  full: string;
}

/** Expand a UGC line like "TNZ027>029-031-KYZ001-051200-" into zone codes. */
export function expandUgc(ugc: string): Set<string> {
  const zones = new Set<string>();
  let prefix = '';
  for (const token of ugc.replace(/\s+/g, '').split('-')) {
    let m = token.match(/^([A-Z]{2}[CZ])(\d{3})(?:>(\d{3}))?$/);
    if (m) prefix = m[1];
    else m = token.match(/^()(\d{3})(?:>(\d{3}))?$/);
    if (!m || !prefix) continue;
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    for (let n = from; n <= to; n++) zones.add(`${prefix}${String(n).padStart(3, '0')}`);
  }
  return zones;
}

/** Re-join the hard-wrapped lines of an NWS text product into paragraphs. */
export function reflow(text: string) {
  return text
    .split(/\n\s*\n/)
    .map((para) => para.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

async function latestProduct(type: 'HWO' | 'AFD', wfo: string) {
  const list = await getJson<{ '@graph': { id: string; issuanceTime: string }[] }>(
    `${API}/products/types/${type}/locations/${wfo}`,
  );
  const latest = list['@graph']?.[0];
  if (!latest) return null;
  const product = await getJson<{ productText: string; issuanceTime: string; issuingOffice: string }>(
    `${API}/products/${latest.id}`,
  );
  return { text: product.productText.replace(/\r/g, ''), issued: new Date(product.issuanceTime), office: product.issuingOffice };
}

function section(text: string, header: RegExp) {
  const m = text.match(header);
  if (!m || m.index == null) return null;
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(/\n\s*\n\.[A-Z]|\n&&|\n\$\$/);
  return reflow(end === -1 ? rest : rest.slice(0, end))
    .split('\n\n')
    .filter((para) => !/^(Issued at|Updated at) \d/i.test(para))
    .join('\n\n');
}

export async function getOfficeText(wfo: string, zone: string): Promise<OfficeText | null> {
  // Fewer than half of NWS offices still publish an HWO through the API.
  const hwo = await latestProduct('HWO', wfo).catch(() => null);
  if (hwo && Date.now() - hwo.issued.getTime() < 30 * 60 * 60 * 1000) {
    const segments = hwo.text.split('$$');
    const segment =
      segments.find((s) => {
        // the UGC block wraps across lines and ends with a 6-digit expiry, e.g. "-061200-"
        const ugc = s.match(/^[A-Z]{2}[CZ]\d{3}[-> 0-9A-Z\n]*?-\d{6}-/m);
        return ugc && expandUgc(ugc[0]).has(zone);
      }) ?? segments[0];
    const body = segment.slice(Math.max(0, segment.search(/This Hazardous Weather Outlook/i)));
    const dayOne = section(body, /\.DAY ONE\.\.\.[^\n]*\n/i);
    return {
      kind: 'HWO',
      title: 'Hazardous Weather Outlook',
      issued: hwo.issued,
      office: hwo.office,
      summaryTitle: 'Today and tonight',
      summary: dayOne ?? reflow(body),
      full: reflow(body),
    };
  }

  const afd = await latestProduct('AFD', wfo);
  if (!afd) return null;
  const headers: [RegExp, string][] = [
    [/\n\.KEY MESSAGES\.\.\.[^\n]*\n/i, 'Key messages'],
    [/\n\.SYNOPSIS\.\.\.[^\n]*\n/i, 'Synopsis'],
    [/\n\.(?:SHORT TERM|NEAR TERM)[^\n]*\n/i, 'Short term'],
    [/\n\.DISCUSSION\.\.\.[^\n]*\n/i, 'Discussion'],
  ];
  for (const [re, title] of headers) {
    const summary = section(afd.text, re);
    if (summary) {
      const start = afd.text.search(/\n\.[A-Z]/);
      return {
        kind: 'AFD',
        title: 'Forecast discussion',
        issued: afd.issued,
        office: afd.office,
        summaryTitle: title,
        summary,
        full: reflow(afd.text.slice(start === -1 ? 0 : start)),
      };
    }
  }
  return null;
}

// One shape for every forecast source, so the home screen and the comparison can treat
// NWS, Open-Meteo's models, Pirate Weather and Google alike. SI units throughout:
// °C, mm (liquid), cm (snow), km/h, hPa, km.

import type { Condition } from './conditions';

export type SourceId =
  | 'nws'
  | 'pirate'
  | 'google'
  | 'ecmwf'
  | 'gfs'
  | 'icon'
  | 'gem'
  | 'hrrr'
  | 'nbm'
  /** Open-Meteo's "best match": a blend of the models above, used for everyday details */
  | 'openmeteo';

export interface HourWx {
  /** start of the hour */
  time: Date;
  tempC: number | null;
  feelsLikeC: number | null;
  dewpointC: number | null;
  /** relative humidity, 0–100 */
  humidity: number | null;
  /** chance of precipitation, 0–100 */
  precipChance: number | null;
  /** liquid-equivalent precipitation in this hour */
  precipMm: number | null;
  /** snowfall in this hour */
  snowCm: number | null;
  /** ice (freezing rain) accumulation in this hour */
  iceMm: number | null;
  windKmh: number | null;
  gustKmh: number | null;
  /** degrees the wind blows from */
  windDir: number | null;
  /** 0–100 */
  cloudCover: number | null;
  uvIndex: number | null;
  condition: Condition | null;
  isDay: boolean | null;
}

/** The sky and chance of rain or snow over half a forecast day. */
export interface HalfDay {
  condition: Condition | null;
  /** 0–100 */
  precipChance: number | null;
}

/**
 * One forecast day, read the way the NWS (and US TV weather) does: today's high, then the
 * low tonight. So `loC` is the low of the night *after* `date`, not of the night before.
 */
export interface DayWx {
  /** local date at the place, YYYY-MM-DD */
  date: string;
  /** highest temperature in the daytime, about 7 AM to 7 PM */
  hiC: number | null;
  /** lowest temperature the night after, about 7 PM to 8 AM */
  loC: number | null;
  /** highest chance of precipitation from 7 AM to 7 AM the next day, 0–100 */
  precipChance: number | null;
  /** liquid-equivalent total, 7 AM to 7 AM (calendar day where a source only gives that) */
  precipMm: number | null;
  /** snow total over the same span */
  snowCm: number | null;
  /** ice (freezing rain) total over the same span */
  iceMm: number | null;
  windKmh: number | null;
  gustKmh: number | null;
  uvIndex: number | null;
  /** one sky for the whole 7 AM to 7 AM day, wet if either half is */
  condition: Condition | null;
  /** the daytime alone, about 7 AM to 7 PM, when the source tells the halves apart */
  daytime: HalfDay | null;
  /** the night after, about 7 PM to 7 AM */
  night: HalfDay | null;
  sunrise: Date | null;
  sunset: Date | null;
  /** a provider's own words for the day, e.g. NWS's detailed forecast */
  text: string | null;
}

export interface CurrentWx {
  time: Date;
  tempC: number | null;
  feelsLikeC: number | null;
  dewpointC: number | null;
  humidity: number | null;
  windKmh: number | null;
  gustKmh: number | null;
  windDir: number | null;
  pressureHpa: number | null;
  visibilityKm: number | null;
  uvIndex: number | null;
  condition: Condition | null;
  isDay: boolean | null;
}

/** Next-hour (or next few hours) precipitation, minute by minute or every 15 minutes. */
export interface MinuteWx {
  time: Date;
  /** intensity, mm per hour (liquid equivalent) */
  precipMmH: number | null;
  /** 0–100, when the source gives one */
  precipChance: number | null;
}

export interface SourceForecast {
  source: SourceId;
  /** when the provider issued or updated it, when it says */
  issued: Date | null;
  /** when this app got it (from the provider, or from the home server's cache) */
  fetched: Date;
  /** IANA time zone the days are counted in */
  timeZone: string;
  current: CurrentWx | null;
  hourly: HourWx[];
  daily: DayWx[];
  minutely: MinuteWx[];
}

export const emptyHour = (time: Date): HourWx => ({
  time,
  tempC: null,
  feelsLikeC: null,
  dewpointC: null,
  humidity: null,
  precipChance: null,
  precipMm: null,
  snowCm: null,
  iceMm: null,
  windKmh: null,
  gustKmh: null,
  windDir: null,
  cloudCover: null,
  uvIndex: null,
  condition: null,
  isDay: null,
});

export const emptyDay = (date: string): DayWx => ({
  date,
  hiC: null,
  loC: null,
  precipChance: null,
  precipMm: null,
  snowCm: null,
  iceMm: null,
  windKmh: null,
  gustKmh: null,
  uvIndex: null,
  condition: null,
  daytime: null,
  night: null,
  sunrise: null,
  sunset: null,
  text: null,
});

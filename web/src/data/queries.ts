// One hook per data source, each with its own refresh rate.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { roundCoord, usePlace, useServerSources, useSettings, type Home } from '../lib/settings';
import { getAirQuality } from './airQuality';
import { rankAlerts } from './alerts';
import { withRestOfToday } from './forecast/compare';
import { consensus, type Consensus } from './forecast/consensus';
import { everyday, type Everyday } from './forecast/everyday';
import { getKeyedForecast, KEYED_SOURCES, type KeyedSource } from './forecast/keyed';
import { fromNws } from './forecast/nws';
import { getOpenMeteo, getOpenMeteoModels, OPEN_METEO_MODELS } from './forecast/openMeteo';
import type { SourceForecast, SourceId } from './forecast/types';
import { practiceAlerts, usePractice } from './practice';
import { getCoverage, getStreams } from './nwr';
import { getReports } from './reports';
import { getDiscussions, getProductText, getWatches } from './spcActive';
import {
  getAlerts,
  getForecast,
  getGrid,
  getWarnings,
  getObservation,
  getOfficeText,
  getPoint,
  getPressureTrend,
  parseAlerts,
  type Alerts,
  type PointInfo,
} from './nws';
import { getOutlook, getRisk, getWeekAtHome, type Hazard } from './spc';

const MIN = 60_000;

export function usePoint(home: Home | null) {
  const lat = home && roundCoord(home.lat);
  const lon = home && roundCoord(home.lon);
  return useQuery({
    queryKey: ['point', lat, lon],
    queryFn: () => getPoint(lat!, lon!),
    enabled: home != null,
    staleTime: 24 * 60 * MIN,
    gcTime: Infinity,
  });
}

/**
 * Dev only: `#/?demo=alerts` replays alerts from the 2023 Selma, AL tornado emergency,
 * shifted so they were issued a few minutes ago. Production builds drop this code.
 */
async function loadDemoAlerts(): Promise<Alerts> {
  const parsed = parseAlerts((await import('../dev/demoAlerts.json')).default as any);
  const offset = Date.now() - 4 * MIN - Math.max(...parsed.alerts.map((a) => a.sent.getTime()));
  const shift = (d: Date | null) => d && new Date(d.getTime() + offset);
  return {
    updated: new Date(),
    alerts: parsed.alerts.map((a) => ({
      ...a,
      sent: shift(a.sent)!,
      onset: shift(a.onset),
      expires: shift(a.expires)!,
      ends: shift(a.ends),
    })),
  };
}

/** True when the alerts include a warning or watch that calls for faster checks. */
function heightened(data: Alerts | undefined) {
  return rankAlerts(data?.alerts ?? []).some((v) => v.shelter || v.watch);
}

/**
 * Alerts for a place. For home, a practice warning (Settings > Practice) is mixed in
 * while practice runs. Checks every minute, every 30 s during a watch or warning.
 */
export function useAlerts(place: Home | null) {
  const demo = import.meta.env.DEV && /[?&]demo=alerts/.test(location.hash);
  const { home } = usePlace();
  const practice = usePractice();
  const isHome = !!place && !!home && place.lat === home.lat && place.lon === home.lon;
  const practiceStart = isHome ? practice : null;
  return useQuery({
    queryKey: ['alerts', place?.lat, place?.lon, demo, practiceStart?.getTime()],
    queryFn: async () => {
      if (import.meta.env.DEV && demo) return loadDemoAlerts();
      const real = getAlerts(roundCoord(place!.lat), roundCoord(place!.lon));
      if (!practiceStart) return real;
      // practice still works offline or when api.weather.gov is down
      const [actual, made] = await Promise.all([real.catch(() => null), practiceAlerts(place!, practiceStart)]);
      return { updated: actual?.updated ?? new Date(), alerts: [...made, ...(actual?.alerts ?? [])] };
    },
    enabled: place != null,
    refetchInterval: (query) => (heightened(query.state.data) ? 30_000 : MIN),
    refetchIntervalInBackground: true,
  });
}

export function useObservation(point: PointInfo | undefined) {
  return useQuery({
    queryKey: ['observation', point?.stationsUrl],
    queryFn: () => getObservation(point!.stationsUrl),
    enabled: !!point,
    refetchInterval: 5 * MIN,
  });
}

export function useForecast(point: PointInfo | undefined) {
  return useQuery({
    queryKey: ['forecast', point?.forecastUrl],
    queryFn: () => getForecast(point!.forecastUrl),
    enabled: !!point,
    refetchInterval: 30 * MIN,
  });
}

export function useHourly(point: PointInfo | undefined) {
  return useQuery({
    queryKey: ['hourly', point?.hourlyUrl],
    queryFn: () => getForecast(point!.hourlyUrl),
    enabled: !!point,
    refetchInterval: 30 * MIN,
  });
}

export function useRisk(home: Home | null) {
  return useQuery({
    queryKey: ['spc-risk', home?.lat, home?.lon],
    queryFn: () => getRisk(home!.lat, home!.lon),
    enabled: home != null,
    refetchInterval: 10 * MIN,
  });
}

export function useOfficeText(point: PointInfo | undefined) {
  return useQuery({
    queryKey: ['office-text', point?.wfo, point?.forecastZone],
    queryFn: () => getOfficeText(point!.wfo, point!.forecastZone),
    enabled: !!point,
    refetchInterval: 30 * MIN,
  });
}

// ── Phase 2: outlooks, SPC products, reports, warnings ─────────────────────

export function useOutlook(day: number, hazard: Hazard) {
  return useQuery({
    queryKey: ['outlook', day, hazard],
    queryFn: () => getOutlook(day, hazard),
    refetchInterval: 10 * MIN,
  });
}

export function useWeek(home: Home | null) {
  return useQuery({
    queryKey: ['week', home?.lat, home?.lon],
    queryFn: () => getWeekAtHome(home!.lat, home!.lon),
    enabled: home != null,
    refetchInterval: 15 * MIN,
  });
}

export function useWatches() {
  return useQuery({ queryKey: ['spc-watches'], queryFn: getWatches, refetchInterval: 2 * MIN });
}

export function useDiscussions() {
  return useQuery({ queryKey: ['spc-mds'], queryFn: getDiscussions, refetchInterval: 2 * MIN });
}

/** Issued text never changes, so cache it for the life of the app. */
export function useProductText(url: string, enabled = true) {
  return useQuery({ queryKey: ['spc-text', url], queryFn: () => getProductText(url), enabled, staleTime: Infinity });
}

export function useReports() {
  return useQuery({ queryKey: ['reports'], queryFn: () => getReports(24), refetchInterval: 5 * MIN });
}

export function useWarnings() {
  const demo = import.meta.env.DEV && /[?&]demo=alerts/.test(location.hash);
  const { home } = usePlace();
  const practice = usePractice();
  return useQuery({
    queryKey: ['warnings', demo, practice?.getTime()],
    queryFn: async () => {
      if (import.meta.env.DEV && demo) return loadDemoAlerts();
      if (!practice || !home) return getWarnings();
      const [actual, made] = await Promise.all([getWarnings().catch(() => null), practiceAlerts(home, practice)]);
      return { updated: actual?.updated ?? new Date(), alerts: [...made.filter((a) => a.geometry), ...(actual?.alerts ?? [])] };
    },
    refetchInterval: MIN,
  });
}

// ── weather radio ──────────────────────────────────────────────────────────

/** NWS's transmitter coverage list: changes rarely, so fetch it once a day. */
export function useRadioCoverage() {
  return useQuery({ queryKey: ['nwr-coverage'], queryFn: getCoverage, staleTime: 24 * 60 * MIN, gcTime: Infinity });
}

/** Streams online now. */
export function useRadioStreams() {
  return useQuery({ queryKey: ['nwr-streams'], queryFn: getStreams, refetchInterval: 5 * MIN });
}

// ── forecast sources, for the everyday screen and the comparison ───────────

/** NWS gridpoint layers: rain, snow and ice amounts, gusts, sky cover. */
export function useGrid(point: PointInfo | undefined) {
  return useQuery({
    queryKey: ['grid', point?.gridUrl],
    queryFn: () => getGrid(point!.gridUrl),
    enabled: !!point?.gridUrl,
    refetchInterval: 30 * MIN,
  });
}

/** Open-Meteo's own blend: current conditions, UV, sunrise and sunset, 15-minute rain. */
export function useOpenMeteo(place: Home | null) {
  return useQuery({
    queryKey: ['open-meteo', place?.lat, place?.lon],
    queryFn: () => getOpenMeteo(place!.lat, place!.lon),
    enabled: place != null,
    refetchInterval: 15 * MIN,
  });
}

/** Six weather models side by side (ECMWF, GFS, ICON, GEM, HRRR, NBM). */
export function useOpenMeteoModels(place: Home | null) {
  return useQuery({
    queryKey: ['open-meteo-models', place?.lat, place?.lon],
    queryFn: () => getOpenMeteoModels(place!.lat, place!.lon),
    enabled: place != null,
    refetchInterval: 30 * MIN,
  });
}

/** Pirate Weather or Google, through the home server (which caches them for every device). */
export function useKeyedForecast(source: KeyedSource, enabled: boolean) {
  return useQuery({
    queryKey: ['keyed-forecast', source],
    queryFn: () => getKeyedForecast(source),
    enabled,
    refetchInterval: 15 * MIN,
    retry: 1,
  });
}

/** The station's pressure change over about 3 hours. */
export function usePressureTrend(stationId: string | undefined) {
  return useQuery({
    queryKey: ['pressure-trend', stationId],
    queryFn: () => getPressureTrend(stationId!),
    enabled: !!stationId,
    refetchInterval: 15 * MIN,
  });
}

export function useAirQuality(place: Home | null) {
  return useQuery({
    queryKey: ['air-quality', place?.lat, place?.lon],
    queryFn: () => getAirQuality(place!.lat, place!.lon),
    enabled: place != null,
    refetchInterval: 30 * MIN,
  });
}

/** Is this place home? Keyed forecasts are looked up for home only. */
function useIsHome(place: Home | null) {
  const { home } = usePlace();
  return !!place && !!home && place.lat === home.lat && place.lon === home.lon;
}

export interface EverydayState {
  /** the merged forecast, once NWS or Open-Meteo has answered */
  data: Everyday | null;
  /** Open-Meteo's blend: current conditions, UV, 15-minute rain */
  best: SourceForecast | undefined;
  /** Pirate Weather (home only, when the server has a key), for the next hour */
  pirate: SourceForecast | undefined;
  nwsDailyUpdated: Date | undefined;
  nwsHourlyUpdated: Date | undefined;
  /** something failed and there's nothing to show yet, or a source failed */
  error: Error | null;
}

/** The Now screen's forecast: NWS, filled in from Open-Meteo (PLAN.md Phase 9). */
export function useEveryday(place: Home | null): EverydayState {
  const serverSources = useServerSources();
  const isHome = useIsHome(place);
  const point = usePoint(place);
  const daily = useForecast(point.data);
  const hourly = useHourly(point.data);
  const grid = useGrid(point.data);
  const best = useOpenMeteo(place);
  const pirate = useKeyedForecast('pirate', isHome && serverSources.includes('pirate'));

  const timeZone = point.data?.timeZone;
  const nwsFetched = Math.max(daily.dataUpdatedAt, hourly.dataUpdatedAt);
  const nws = useMemo(
    () => (timeZone ? fromNws({ daily: daily.data, hourly: hourly.data, grid: grid.data, timeZone, fetched: new Date(nwsFetched) }) : null),
    [timeZone, daily.data, hourly.data, grid.data, nwsFetched],
  );
  const data = useMemo(() => everyday(nws, best.data ?? null), [nws, best.data]);
  const error = (daily.error ?? hourly.error ?? best.error ?? point.error ?? null) as Error | null;
  return {
    data,
    best: best.data,
    pirate: pirate.data,
    nwsDailyUpdated: daily.data?.updated,
    nwsHourlyUpdated: hourly.data?.updated,
    error,
  };
}

export interface ForecastSources {
  /** every source that has answered, in one shape */
  forecasts: SourceForecast[];
  /** sources still loading their first answer */
  waiting: SourceId[];
  /** sources whose latest request failed (an earlier answer may still be in `forecasts`) */
  failed: { source: SourceId; error: Error }[];
}

/**
 * Every forecast for a place. Pirate Weather and Google are looked up for home only, and
 * only when the home server has their keys (PLAN.md §7, decision 4).
 */
export function useForecastSources(place: Home | null): ForecastSources {
  const serverSources = useServerSources();
  const isHome = useIsHome(place);
  const point = usePoint(place);
  const daily = useForecast(point.data);
  const hourly = useHourly(point.data);
  const grid = useGrid(point.data);
  const best = useOpenMeteo(place);
  const models = useOpenMeteoModels(place);
  const pirate = useKeyedForecast('pirate', isHome && serverSources.includes('pirate'));
  const google = useKeyedForecast('google', isHome && serverSources.includes('google'));
  const keyed: Record<KeyedSource, typeof pirate> = { pirate, google };

  const timeZone = point.data?.timeZone;
  const nwsFetched = Math.max(daily.dataUpdatedAt, hourly.dataUpdatedAt);
  const forecasts = useMemo(() => {
    const list: SourceForecast[] = [];
    const nws =
      timeZone &&
      fromNws({ daily: daily.data, hourly: hourly.data, grid: grid.data, timeZone, fetched: new Date(nwsFetched) });
    if (nws) list.push(nws);
    if (best.data) list.push(best.data);
    if (models.data) list.push(...models.data);
    for (const s of KEYED_SOURCES) {
      const data = keyed[s].data;
      if (data) list.push(data);
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeZone, daily.data, hourly.data, grid.data, nwsFetched, best.data, models.data, pirate.data, google.data]);

  const waiting: SourceId[] = [];
  const failed: ForecastSources['failed'] = [];
  const track = (source: SourceId, q: { isLoading: boolean; error: unknown }) => {
    if (q.isLoading) waiting.push(source);
    if (q.error) failed.push({ source, error: q.error as Error });
  };
  track('nws', { isLoading: daily.isLoading || hourly.isLoading, error: daily.error ?? hourly.error });
  track('openmeteo', best);
  // the six models come in one call, so they wait and fail together
  for (const s of Object.values(OPEN_METEO_MODELS)) track(s, models);
  for (const s of KEYED_SOURCES) track(s, keyed[s]);

  return { forecasts, waiting, failed };
}

export interface Comparison extends ForecastSources {
  /** the middle value of the counted sources, with their spread */
  consensus: Consensus;
  /** the sources shown: everything that answered, less those turned off in Settings; today's rain is from now on */
  shown: SourceForecast[];
  off: SourceId[];
}

/** Every forecast for a place, and what they say together (PLAN.md Phase 11). */
export function useComparison(place: Home | null): Comparison {
  const sources = useForecastSources(place);
  const { forecastOff } = useSettings();
  // sources drop out of the middle value after 6 hours; checking every 10 minutes is plenty
  const bucket = Math.floor(Date.now() / 600_000);
  const offKey = forecastOff.join(',');
  const value = useMemo(() => {
    const off = new Set(forecastOff);
    const at = new Date(bucket * 600_000);
    // today's rain counts only the hours still ahead
    const forecasts = withRestOfToday(sources.forecasts, at);
    return {
      consensus: consensus(forecasts, at, { off }),
      shown: forecasts.filter((f) => !off.has(f.source)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources.forecasts, offKey, bucket]);
  return { ...sources, ...value, off: forecastOff };
}

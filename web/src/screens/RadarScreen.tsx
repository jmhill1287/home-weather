import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Segmented } from '../components/Segmented';
import { usePoint, useWarnings, useWatches } from '../data/queries';
import { age, clockTime, kmhToUnit, WIND_LABEL } from '../lib/format';
import { useNow } from '../lib/hooks';
import { runWithRetry } from '../lib/retry';
import { useHomeSevere } from '../lib/severe';
import { updateSettings, usePlace, useSettings } from '../lib/settings';
import { compassWord } from '../lib/stormMotion';
import { GeoLayer, type FeatureCollection } from '../map/GeoLayer';
import { WarningLayer, WatchLayer } from '../map/layers';
import { RADAR_ZOOM, WxMap } from '../map/WxMap';
import { colorAt, CORRELATION, cssGradient, DIFFERENTIAL, PHASE, REFLECTIVITY, VELOCITY, type Palette } from '../radar/colormaps';
import { forecastFrames, forecastKind, fromNow, PRECIP_TYPES, rampGradient, runAge } from '../radar/forecast';
import { ForecastLayer } from '../radar/ForecastLayer';
import { MosaicLayer } from '../radar/MosaicLayer';
import { RadarLayer } from '../radar/RadarLayer';
import { motionAt, tracking, type TimedMotion } from '../radar/relative';
import { Scrubber } from '../radar/Scrubber';
import { RADAR_SITES, sitesNear } from '../radar/sites';
import {
  availableTilts,
  dropOlder,
  forecastRun,
  hasLive,
  listScans,
  loadLive,
  loadMotions,
  loadRelative,
  loadScan,
  loadStorm,
  MOSAIC_MINUTES,
  mosaicValid,
  productCode,
  relativeKey,
  type ForecastKind,
  type ProductLetter,
  type Scan,
  type ScanRef,
} from '../radar/source';
import { StormLayer } from '../radar/StormLayer';
import './radar.css';

type Mode = 'mosaic' | ProductLetter;

const PRODUCT_INFO: Record<ProductLetter, { label: string; name: string; palette: Palette }> = {
  B: { label: 'Reflectivity', name: 'Reflectivity', palette: REFLECTIVITY },
  G: { label: 'Velocity', name: 'Velocity', palette: VELOCITY },
  C: { label: 'CC', name: 'Correlation coefficient', palette: CORRELATION },
  X: { label: 'ZDR', name: 'Differential reflectivity', palette: DIFFERENTIAL },
  K: { label: 'KDP', name: 'Specific differential phase', palette: PHASE },
};
const MODES: [Mode, string][] = [
  ['mosaic', 'Mosaic'],
  ...(Object.keys(PRODUCT_INFO) as ProductLetter[]).map((l): [Mode, string] => [l, PRODUCT_INFO[l].label]),
];
const LOOP_LENGTH = 8;
const MIN = 60_000;
type Span = 'radar' | 'forecast';
const SPANS: [Span, string][] = [
  ['radar', 'Radar'],
  ['forecast', 'Forecast'],
];
const NO_MOTIONS: TimedMotion[] = [];
const AGE_CLASS = { fresh: '', stale: ' radar__age--stale', old: ' radar__age--old' };

/** Load scans in the background, newest first, and hand back the ones that are ready (oldest first). */
function useScans(refs: ScanRef[] | undefined) {
  const [loaded, setLoaded] = useState<Map<string, Scan>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const keys = refs?.map((r) => r.key).join('|') ?? '';
  useEffect(() => {
    setError(null);
    if (!refs?.length) return;
    // let go of scans that have left the loop
    dropOlder(refs);
    setLoaded((prev) => new Map([...prev].filter(([key]) => refs.some((r) => r.key === key))));
    return runWithRetry(
      [...refs].reverse(),
      async (ref, stopped) => {
        const scan = await loadScan(ref);
        if (!stopped()) setLoaded((prev) => (prev.has(ref.key) ? prev : new Map(prev).set(ref.key, scan)));
      },
      setError,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
  const scans = (refs ?? []).map((r) => loaded.get(r.key)).filter((s): s is Scan => !!s);
  return { scans, error };
}

/** Storm relative versions of velocity scans, by the original scan's key, newest computed first. */
function useRelative(scans: Scan[], motions: TimedMotion[], enabled: boolean) {
  const [ready, setReady] = useState<Map<string, Scan>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const jobs = enabled
    ? scans.flatMap((scan) => {
        const motion = motionAt(motions, scan.l3.time);
        return motion ? [{ scan, motion, key: relativeKey(scan, motion) }] : [];
      })
    : [];
  useEffect(() => {
    setError(null);
    return runWithRetry(
      [...jobs].reverse(),
      async (job, stopped) => {
        const relative = await loadRelative(job.scan, job.motion);
        if (stopped()) return;
        // keep only scans still in the loop; an older version stays up until its replacement is ready
        setReady((prev) => {
          const kept = [...prev].filter(([key]) => scans.some((s) => s.key === key));
          return new Map(kept).set(job.scan.key, relative);
        });
      },
      setError,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs.map((j) => j.key).join('|')]);
  return { ready, error };
}

/** The newest storm product issued no later than the scan being shown. */
function useStormAt(site: string, code: 'NST' | 'NCR' | 'NMD', at: Date | undefined, enabled: boolean, fast: boolean) {
  const list = useQuery({
    queryKey: ['storm-list', site, code],
    queryFn: () => listScans(site, code, 12),
    enabled,
    refetchInterval: fast ? MIN : 2 * MIN,
  });
  const ref = at ? [...(list.data ?? [])].reverse().find((r) => r.time.getTime() <= at.getTime() + 2 * MIN) : undefined;
  return useQuery({
    queryKey: ['storm', ref?.key],
    queryFn: () => loadStorm(ref!),
    enabled: enabled && !!ref,
    staleTime: Infinity,
  }).data;
}

function rings(lat: number, lon: number): FeatureCollection {
  const toRad = Math.PI / 180;
  const features = [50, 100].map((miles) => {
    const δ = (miles * 1.609344) / 6371;
    const coords: number[][] = [];
    for (let b = 0; b <= 360; b += 3) {
      const θ = b * toRad;
      const φ1 = lat * toRad;
      const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
      const λ2 = lon * toRad + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
      coords.push([λ2 / toRad, φ2 / toRad]);
    }
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { miles } };
  });
  return { type: 'FeatureCollection', features };
}

const hex = ([r, g, b]: number[]) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;

function tickPosition(p: Palette, value: number) {
  const lo = p.stops[0][0];
  const hi = p.stops[p.stops.length - 1][0];
  return ((value - lo) / (hi - lo)) * 100;
}

export default function RadarScreen() {
  const settings = useSettings();
  const { home, place, where } = usePlace();
  // a warning to shelter from at home: check for new scans twice as often
  const fast = !!useHomeSevere().shelter;
  const now = useNow(10_000);
  const point = usePoint(place);
  const tz = point.data?.timeZone;

  const [mode, setMode] = useState<Mode>(place ? 'B' : 'mosaic');
  const [tiltFor, setTiltFor] = useState<Partial<Record<ProductLetter, number>>>({});
  const [chosenSite, setChosenSite] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  // the weather service names each place's radar; it's nearly always the nearest, so start there while that loads
  const nearPlace = useMemo(() => (place ? sitesNear(place) : null), [place]);
  const site = chosenSite ?? point.data?.radarStation ?? nearPlace?.[0].id ?? 'KTLX';
  const siteInfo = RADAR_SITES.find((s) => s.id === site);

  const nearby = useMemo(
    () => (nearPlace ?? sitesNear(siteInfo ?? { lat: 39, lon: -96 })).slice(0, 6),
    [nearPlace, siteInfo],
  );

  // ── single-site scans
  const siteMode = mode !== 'mosaic';
  const letter: ProductLetter = siteMode ? mode : 'B';
  const tilts = useQuery({
    queryKey: ['tilts', site, letter],
    queryFn: () => availableTilts(site, letter),
    enabled: siteMode,
    staleTime: 30 * MIN,
  });
  const tilt = tilts.data?.includes(tiltFor[letter] ?? 0) ? (tiltFor[letter] ?? 0) : (tilts.data?.[0] ?? 0);
  const code = productCode(letter, tilt);
  const refs = useQuery({
    queryKey: ['scans', site, code],
    queryFn: () => listScans(site, code, LOOP_LENGTH),
    enabled: siteMode,
    refetchInterval: fast ? 30_000 : MIN,
  });
  const { scans: archived, error: scanError } = useScans(siteMode ? refs.data : undefined);

  // the newest lowest-tilt sweep from the real-time Level 2 feed, minutes ahead of Level 3
  const liveEnabled = siteMode && tilt === (tilts.data?.[0] ?? 0) && hasLive(letter);
  const live = useQuery({
    queryKey: ['live', site, letter],
    queryFn: () => loadLive(site, letter),
    enabled: liveEnabled,
    refetchInterval: fast ? 15_000 : 30_000,
    // a sweep is several MB, and the worker can hand it over again
    gcTime: 0,
  });
  const newestArchived = archived.at(-1)?.l3.time.getTime() ?? 0;
  const liveScan = liveEnabled && live.data && live.data.l3.time.getTime() > newestArchived + 30_000 ? live.data : null;
  const scans = liveScan ? [...archived, liveScan] : archived;

  // ── storm relative velocity: the same scans with the storms' own motion taken out
  const [wantRelative, setWantRelative] = useState(false);
  const motions = useQuery({
    queryKey: ['storm-motions', site],
    queryFn: () => loadMotions(site, LOOP_LENGTH),
    enabled: letter === 'G',
    refetchInterval: fast ? 30_000 : MIN,
  });
  // while another tilt's list loads, go by the newest motion so the switch doesn't flicker
  const newestVelocity = refs.data?.at(-1)?.time ?? motions.data?.at(-1)?.time;
  const canBeRelative = !!motions.data && !!newestVelocity && tracking(motions.data, newestVelocity);
  const relative = letter === 'G' && wantRelative && canBeRelative;
  /** why storm relative can't be turned on */
  const noMotion = motions.data
    ? canBeRelative || !newestVelocity
      ? null
      : `${site} isn’t tracking any storms, so storm relative is off`
    : motions.error
      ? 'Storm relative is off: the storm motion didn’t load'
      : null;
  const { ready: relativeScans, error: relativeError } = useRelative(scans, motions.data ?? NO_MOTIONS, relative);

  // ── mosaic
  const valid = useQuery({ queryKey: ['mosaic-valid'], queryFn: mosaicValid, enabled: !siteMode, refetchInterval: MIN });

  // ── forecast radar: the HRRR model's, the same whichever product the radar shows
  const ahead = settings.radarAhead;
  const kind = forecastKind(settings.radarColors, now);
  const run = useQuery({
    queryKey: ['forecast-run', ahead],
    queryFn: () => forecastRun(ahead),
    refetchInterval: 5 * MIN,
  });
  const minute = Math.floor(now.getTime() / MIN);
  const frames = useMemo(
    () => (run.data ? forecastFrames(run.data, new Date(minute * MIN), ahead) : []),
    [run.data, minute, ahead],
  );
  // which forecast frames have loaded, so playback can wait for the next one
  const loadedFrames = useRef(new Set<number>());
  const onFramesLoaded = useCallback((m: Set<number>) => (loadedFrames.current = m), []);

  // ── loop state: radar first, then the forecast
  const pastTimes = siteMode
    ? scans.map((s) => s.l3.time)
    : valid.data
      ? MOSAIC_MINUTES.map((m) => new Date(valid.data.getTime() - m * MIN))
      : [];
  const pastCount = pastTimes.length;
  const pastLast = pastCount - 1;
  const times = [...pastTimes, ...frames.map((f) => f.time)];
  /** the radar scan on screen; -1 follows the newest */
  const [pastIndex, setPastIndex] = useState(-1);
  /** the forecast frame on screen, or null while showing radar */
  const [future, setFuture] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const pastCurrent = pastIndex < 0 || pastIndex > pastLast ? pastLast : pastIndex;
  const futureIndex = future != null && frames.length ? Math.min(future, frames.length - 1) : null;
  const inFuture = futureIndex != null;
  /** Forecast is picked but its frames haven't come yet */
  const awaitingForecast = future != null && !inFuture;
  const current = inFuture ? pastCount + futureIndex : pastCurrent;
  const span: Span = future != null ? 'forecast' : 'radar';

  // follow the newest scan unless the person has scrubbed back
  useEffect(() => {
    if (!playing) setPastIndex(-1);
  }, [site, code, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // play radar or forecast, holding on the last frame for a moment before starting over
  const hold = useRef(0);
  const wait = useRef(0);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  useEffect(() => {
    if (!playing || (inFuture ? frames.length : pastCount) < 2) return;
    const id = setInterval(() => {
      if (inFuture) {
        setFuture((f) => {
          const list = framesRef.current;
          const at = Math.min(f ?? 0, list.length - 1);
          if (at < list.length - 1) {
            // wait up to 4 seconds for the next frame's tiles, then go on anyway
            if (!loadedFrames.current.has(list[at + 1].minute) && wait.current++ < 6) return at;
            wait.current = 0;
            return at + 1;
          }
          if (hold.current++ < 2) return at;
          hold.current = 0;
          return 0;
        });
      } else {
        setPastIndex((i) => {
          const at = i < 0 ? pastLast : i;
          if (at < pastLast) return at + 1;
          if (hold.current++ < 2) return at;
          hold.current = 0;
          return 0;
        });
      }
    }, 650);
    return () => clearInterval(id);
  }, [playing, inFuture, pastLast, pastCount, frames.length]);

  const chooseSpan = (s: Span) => {
    hold.current = 0;
    wait.current = 0;
    if (s === 'forecast') setFuture(0);
    else {
      setFuture(null);
      setPastIndex(-1);
    }
  };

  const shownTime = times[current];
  const pastTime = pastTimes[pastCurrent];
  const latestTime = pastTimes[pastLast];
  const runClass = run.data ? AGE_CLASS[runAge(run.data, now)] : '';
  const minutesOld = latestTime ? (now.getTime() - latestTime.getTime()) / MIN : 0;
  const ageClass = minutesOld >= 20 ? ' radar__age--old' : minutesOld >= 10 ? ' radar__age--stale' : '';

  const info = PRODUCT_INFO[letter];
  const palette = info.palette;
  const name = relative ? 'Storm relative velocity' : info.name;
  const windUnit = WIND_LABEL[settings.wind];
  const toUnit = (ms: number) => Math.round(kmhToUnit(ms * 3.6, settings.wind));

  const warnings = useWarnings();
  const watches = useWatches();
  const measured = siteMode ? (scans[pastCurrent] ?? null) : null;
  // the loop keeps its place when switching; a frame not computed yet is blank for a moment
  const scan = relative ? ((measured && relativeScans.get(measured.key)) ?? null) : measured;
  const stormMotion = relative && measured ? motionAt(motions.data!, measured.l3.time) : null;
  const ringData = useMemo(() => (siteInfo ? rings(siteInfo.lat, siteInfo.lon) : null), [siteInfo]);

  // storm tracks, TVS and mesocyclones matched to the scan on screen
  const tracks = useStormAt(site, 'NST', pastTime, siteMode, fast);
  const tvs = useStormAt(site, 'NCR', pastTime, siteMode, fast);
  const meso = useStormAt(site, 'NMD', pastTime, siteMode, fast);

  const elevation = scan ? `${scan.l3.elevation.toFixed(1)}°` : '';
  const showingLive = !!scan && scan === liveScan;
  const describe = (value: number | null, rangeFolded: boolean) => {
    if (rangeFolded) return { title: 'Range folded', detail: 'The radar can’t measure velocity here', color: '#7b3fbf' };
    if (value == null) return null;
    const detail = `${name} at ${elevation}`;
    const color = hex(colorAt(palette, value));
    switch (letter) {
      case 'G': {
        const speed = toUnit(Math.abs(value));
        const title = speed === 0 ? `0 ${windUnit}` : `${speed} ${windUnit} ${value < 0 ? 'toward' : 'away from'} the radar`;
        return { title: relative ? `${title}, relative to the storms` : title, detail, color };
      }
      case 'C':
        return { title: value.toFixed(2), detail: value < 0.8 ? `${detail}. Low values can mean debris or non-weather targets` : detail, color };
      case 'X':
        return { title: `${value.toFixed(1)} dB`, detail, color };
      case 'K':
        return { title: `${value.toFixed(2)} °/km`, detail, color };
      default:
        return { title: `${Math.round(value)} dBZ`, detail, color };
    }
  };

  // what an open popup says once the frame on screen has no reading at its spot
  const describeNone = (why: 'loading' | 'range' | 'echo') => {
    if (why === 'loading') return { title: 'No reading', detail: name };
    const detail = `${name} at ${elevation}`;
    return why === 'range' ? { title: 'Out of the radar’s range', detail } : { title: 'No echo', detail };
  };

  // keep the map's attribution just above the floating panel
  const panelRef = useRef<HTMLElement>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setPanelHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // the panel folds down to just the loop, so more of the map shows on a phone
  const compact = settings.radarControls === 'compact';
  const setCompact = (c: boolean) => updateSettings({ radarControls: c ? 'compact' : 'full' });
  // a swipe on the handle folds (down) or unfolds (up); a tap toggles
  const swipe = useRef<{ y: number; done: boolean } | null>(null);
  const fold = (
    <button
      className="radar__fold"
      aria-expanded={!compact}
      aria-label={compact ? 'Show all radar controls' : 'Hide radar controls'}
      onPointerDown={(e) => {
        swipe.current = { y: e.clientY, done: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerUp={(e) => {
        const s = swipe.current;
        const dy = s ? e.clientY - s.y : 0;
        if (s && Math.abs(dy) > 24) {
          setCompact(dy > 0);
          s.done = true;
          // the click that follows this pointerup must not undo the swipe
          setTimeout(() => (swipe.current = null), 0);
        }
      }}
      onClick={() => {
        if (!swipe.current?.done) setCompact(!compact);
        swipe.current = null;
      }}
    >
      <svg viewBox="0 0 28 14" aria-hidden="true">
        <path d={compact ? 'M4 10 14 4l10 6' : 'M4 4l10 6 10-6'} />
      </svg>
    </button>
  );

  const loading = siteMode ? !scans.length : !valid.data;
  const manyTilts = !!tilts.data && tilts.data.length > 1;
  const noTilts = siteMode && tilts.data && tilts.data.length === 0;
  const problem = noTilts
    ? `${site} isn’t sending ${info.name.toLowerCase()} right now`
    : siteMode
      ? ((refs.error as Error | null)?.message ?? scanError ?? (relative ? relativeError : null))
      : (valid.error as Error | null)?.message;
  const forecastProblem = future != null && run.error && !run.data ? (run.error as Error).message : null;
  const timeLabel = shownTime
    ? `${clockTime(shownTime, tz)}${inFuture ? `, forecast ${fromNow(shownTime, now)}` : ''}`
    : 'loading';

  return (
    <div className="radar" style={{ '--panel-h': `${panelHeight}px` } as CSSProperties}>
      <WxMap className="radar__map" home={home} place={place} homeZoom={RADAR_ZOOM} label="Radar map">
        <MosaicLayer valid={valid.data} frame={inFuture ? -1 : current} visible={!siteMode} />
        <RadarLayer
          scan={scan}
          loopKeys={(relative ? [...relativeScans.values()] : scans).map((s) => s.key)}
          palette={palette}
          visible={siteMode && !inFuture}
          describe={describe}
          describeNone={describeNone}
        />
        <ForecastLayer
          run={run.data}
          kind={kind}
          frames={frames}
          current={futureIndex}
          playing={playing}
          onLoaded={onFramesLoaded}
        />
        <GeoLayer
          id="range-rings"
          data={siteMode && !inFuture ? ringData : null}
          below="labels"
          line={{ 'line-color': 'rgba(183,187,200,0.45)', 'line-width': 1, 'line-dasharray': [3, 3] }}
        />
        <WatchLayer products={watches.data} visible now={now} timeZone={tz} />
        <WarningLayer alerts={warnings.data?.alerts} now={now} timeZone={tz} />
        <StormLayer
          tracks={tracks}
          tvs={tvs}
          meso={meso}
          place={place}
          where={where}
          wind={settings.wind}
          timeZone={tz}
          visible={siteMode && !inFuture}
        />
      </WxMap>

      <div className="radar__top">
        {siteMode ? (
          <button className="radar__site" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            <span className="radar__site-id">{site}</span>
            <span className="radar__site-name">{siteInfo?.name ?? 'Radar site'}</span>
          </button>
        ) : (
          <span className="radar__site radar__site--static">
            <span className="radar__site-id">US</span>
            <span className="radar__site-name">National mosaic</span>
          </span>
        )}
        {inFuture && run.data ? (
          <span className={`radar__age${runClass}`}>Model run {age(run.data, now)}</span>
        ) : (
          latestTime && <span className={`radar__age${ageClass}`}>Latest {age(latestTime, now)}</span>
        )}
      </div>

      {inFuture && run.data && (
        <p className="radar__forecast" role="status">
          <strong>Forecast</strong>, not radar
        </p>
      )}

      {picking && siteMode && (
        <div className="radar__sites" role="dialog" aria-label="Choose a radar">
          <p className="radar__sites-title">Radars near {place ? where : site}</p>
          <ul>
            {nearby.map((s) => (
              <li key={s.id}>
                <button
                  className="radar__sites-item"
                  aria-current={s.id === site ? 'true' : undefined}
                  onClick={() => {
                    setChosenSite(s.id === point.data?.radarStation ? null : s.id);
                    setPicking(false);
                  }}
                >
                  <span className="radar__site-id">{s.id}</span>
                  <span>{s.name}</span>
                  <span className="radar__sites-km">{Math.round(s.km / 1.609344)} mi</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <section ref={panelRef} className={`radar__panel${compact ? ' radar__panel--compact' : ''}`} aria-label="Radar controls">
        {fold}
        {/* the product picks what the radar shows; the forecast is always the model's composite */}
        {!compact && span === 'radar' && (
          <Segmented<Mode> legend="Radar product" hideLegend name="radar-mode" value={mode} options={MODES} onChange={setMode} />
        )}

        {!compact && siteMode && !inFuture && (manyTilts || letter === 'G') && (
          <div className="radar__tilts">
            {manyTilts && (
              <Segmented<string>
                legend="Elevation"
                hideLegend
                name="radar-tilt"
                value={String(tilt)}
                options={tilts.data!.map((t) => [String(t), t === 0 ? 'Lowest tilt' : `Tilt ${t + 1}`])}
                onChange={(t) => setTiltFor({ ...tiltFor, [letter]: Number(t) })}
              />
            )}
            {letter === 'G' && (
              <div className="choice__options radar__relative">
                <label className="choice__option">
                  <input
                    type="checkbox"
                    checked={relative}
                    disabled={!canBeRelative}
                    aria-describedby={noMotion ? 'radar-no-motion' : undefined}
                    onChange={(e) => setWantRelative(e.target.checked)}
                  />
                  <span>Storm relative</span>
                </label>
              </div>
            )}
            {letter === 'G' && noMotion && (
              <p id="radar-no-motion" className="radar__note">
                {noMotion}
              </p>
            )}
          </div>
        )}

        <div className="radar__loop">
          <button
            className="radar__play"
            onClick={() => setPlaying(!playing)}
            disabled={(inFuture ? frames.length : pastCount) < 2}
            aria-label={playing ? 'Pause the loop' : inFuture ? 'Play the forecast' : 'Play the loop'}
          >
            {playing ? (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="6" y="5" width="4" height="14" rx="1" />
                <rect x="14" y="5" width="4" height="14" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5.5v13l11-6.5z" />
              </svg>
            )}
          </button>
          <div className="radar__span">
            <Segmented<Span> legend="Show" hideLegend name="radar-span" value={span} options={SPANS} onChange={chooseSpan} />
          </div>
          <span className="radar__time">
            {awaitingForecast
              ? forecastProblem
                ? 'No forecast'
                : 'Loading'
              : shownTime
                ? clockTime(shownTime, tz)
                : loading
                  ? 'Loading'
                  : ''}
            {inFuture ? (
              <span className="radar__ago radar__ago--forecast">{compact ? 'Forecast' : fromNow(shownTime, now)}</span>
            ) : compact ? (
              <span className="radar__ago">{relative ? 'Storm relative' : siteMode ? info.name : 'Mosaic'}</span>
            ) : (
              shownTime && current !== pastLast && !awaitingForecast && <span className="radar__ago">{age(shownTime, now)}</span>
            )}
          </span>
          <Scrubber
            times={times}
            futureFrom={frames.length ? pastCount : undefined}
            liveIndex={liveScan ? pastLast : undefined}
            index={current}
            onChange={(i) => {
              setPlaying(false);
              if (i >= pastCount) setFuture(i - pastCount);
              else {
                setFuture(null);
                setPastIndex(i === pastLast ? -1 : i);
              }
            }}
            label={timeLabel}
          />
        </div>

        {compact ? null : future != null ? (
          <>
            <div className="radar__fcopts">
              <Segmented<'6' | '12'>
                legend="How far ahead"
                hideLegend
                name="radar-ahead"
                value={String(ahead) as '6' | '12'}
                options={[
                  ['6', 'Next 6 hours'],
                  ['12', 'Next 12 hours'],
                ]}
                onChange={(v) => {
                  // the frames are a different set, so start from the first
                  setFuture(0);
                  updateSettings({ radarAhead: v === '12' ? 12 : 6 });
                }}
              />
              <Segmented<ForecastKind>
                legend="Colors"
                hideLegend
                name="radar-colors"
                value={kind}
                options={[
                  ['REFD', 'Radar colors'],
                  ['REFP', 'Rain and snow'],
                ]}
                onChange={(v) => updateSettings({ radarColors: v })}
              />
            </div>
            {kind === 'REFP' && (
              <div className="ptype" role="group" aria-labelledby="ptype-h">
                <span id="ptype-h" className="colorbar__title ptype__title">
                  What’s falling, light to heavy
                </span>
                {PRECIP_TYPES.map((t) => (
                  <span key={t.name} className="ptype__item">
                    <span className="ptype__name">{t.name}</span>
                    <span className="ptype__ramp" style={{ background: rampGradient(t.colors) }} aria-hidden="true" />
                  </span>
                ))}
              </div>
            )}
          </>
        ) : siteMode ? (
          <div className="colorbar">
            <span className="colorbar__title">
              {name}
              {elevation && ` at ${elevation}`}
              {showingLive && <span className="radar__live">Live, Level 2</span>}
            </span>
            {stormMotion && (
              <span className="colorbar__motion">
                Storms moving {compassWord(stormMotion.bearing)} at {Math.round(kmhToUnit(stormMotion.kmh, settings.wind))} {windUnit}
              </span>
            )}
            <span className="colorbar__ramp" style={{ background: cssGradient(palette) }} aria-hidden="true" />
            <span className="colorbar__ticks">
              {palette.ticks.map((t) => (
                <span key={t} style={{ left: `${tickPosition(palette, t)}%` }}>
                  {letter === 'G' ? toUnit(Math.abs(t)) : t}
                </span>
              ))}
            </span>
            <span className="colorbar__ends">
              <span>{palette.ends[0]}</span>
              <span>{letter === 'G' ? windUnit : palette.units}</span>
              <span>{palette.ends[1]}</span>
            </span>
          </div>
        ) : null}

        {problem && !inFuture && <p className="problem">{problem}. Trying again every minute.</p>}
        {forecastProblem && <p className="problem">{forecastProblem}. Trying again every 5 minutes.</p>}
      </section>
    </div>
  );
}

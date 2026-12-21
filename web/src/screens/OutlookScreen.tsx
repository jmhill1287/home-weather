import { useMemo, useState } from 'react';
import { DayStrip } from '../components/DayStrip';
import { Freshness } from '../components/Freshness';
import { categoryName, MEANING } from '../components/RiskLadder';
import { Segmented } from '../components/Segmented';
import { useDiscussions, useOutlook, usePoint, useProductText, useReports, useWatches, useWeek } from '../data/queries';
import { REPORT_COLORS, type ReportKind } from '../data/reports';
import { categoryAt, hazardAt, HAZARD_NAMES, hazardsForDay, outlookPage, type Hazard, type Outlook } from '../data/spc';
import type { SpcProduct } from '../data/spcActive';
import { clockTime, untilTime } from '../lib/format';
import { bounds, distanceKm, distanceToKm, type Geometry } from '../lib/geo';
import { useNow } from '../lib/hooks';
import { usePlace, type Home } from '../lib/settings';
import { DiscussionLayer, OutlookLayers, ReportLayer, WATCH_COLORS, WatchLayer } from '../map/layers';
import { WxMap } from '../map/WxMap';
import './outlook.css';

/** Watches, discussions and storm reports farther than this from the place aren't shown. */
const NEAR_MILES = 100;
const NEAR_KM = NEAR_MILES * 1.609344;

const HAZARD_WORD: Record<Hazard, string> = { cat: '', torn: 'a tornado', wind: 'damaging wind', hail: 'large hail', prob: 'severe storms' };
const HAZARD_SHORT: Record<Hazard, string> = { cat: '', torn: 'tornado', wind: 'wind', hail: 'hail', prob: 'severe' };

/** What the selected outlook means at a place: a short headline and one line of detail. */
function atPlace(o: Outlook, home: Home, where: string): [string, string] {
  if (o.hazard === 'cat') {
    const category = categoryAt(o.areas, home.lon, home.lat);
    return [categoryName(category), category ? MEANING[category.code] : 'Outside every thunderstorm area'];
  }
  const all = { features: [...o.areas.features, ...o.intensity.features] };
  const { percent, intensityGroup } = hazardAt(all, home.lon, home.lat);
  const floor = o.day >= 4 ? 15 : o.hazard === 'torn' ? 2 : 5;
  const headline = percent ? `${percent}% ${HAZARD_SHORT[o.hazard]}` : `Under ${floor}% ${HAZARD_SHORT[o.hazard]}`;
  const detail = `Chance of ${HAZARD_WORD[o.hazard]} within 25 miles of ${where}${
    intensityGroup ? `. Conditional intensity group ${intensityGroup}` : ''
  }`;
  return [headline, detail];
}

function Legend({ outlook }: { outlook: Outlook }) {
  const seen = new Map<string, { label: string; fill: string; stroke: string; dn: number }>();
  for (const f of outlook.areas.features as any[]) {
    const p = f.properties;
    if (!seen.has(p.LABEL)) seen.set(p.LABEL, { label: p.LABEL2, fill: p.fill, stroke: p.stroke, dn: p.DN });
  }
  const cigs = [...new Set(outlook.intensity.features.map((f) => f.properties.LABEL))].sort();
  const items = [...seen.values()].sort((a, b) => a.dn - b.dn);
  if (!items.length) {
    return <p className="fresh">SPC hasn’t outlined any areas for this day.</p>;
  }
  return (
    <ul className="legend">
      {items.map((i) => (
        <li key={i.label}>
          <span className="legend__swatch" style={{ background: i.fill, borderColor: i.stroke }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
      {cigs.map((c) => (
        <li key={c}>
          <span className={`legend__swatch legend__swatch--hatch legend__swatch--${c.toLowerCase()}`} aria-hidden="true" />
          Conditional intensity group {c.slice(3)}
        </li>
      ))}
    </ul>
  );
}

function ProductRow({
  product,
  open,
  onToggle,
  onShow,
  now,
  timeZone,
}: {
  product: SpcProduct;
  open: boolean;
  onToggle: () => void;
  onShow: () => void;
  now: Date;
  timeZone?: string;
}) {
  // fetch the text for the summary line even when closed; it's cached for good once loaded
  const text = useProductText(product.textUrl);
  const summary = text.data
    ? [text.data.pds ? 'Particularly dangerous situation' : '', text.data.summary, text.data.watchChance != null ? `Watch chance ${text.data.watchChance}%` : '']
        .filter(Boolean)
        .join('. ')
    : '';
  return (
    <li className="alert-row">
      <button className="alert-row__head" aria-expanded={open} onClick={onToggle}>
        <span className="alert-row__swatch" style={{ background: WATCH_COLORS[product.kind] }} aria-hidden="true" />
        <span className="alert-row__main">
          <span className="alert-row__title">{product.title}</span>
          {summary && <span className="alert-row__where">{summary}</span>}
        </span>
        {product.expires && <span className="alert-row__until">until {untilTime(product.expires, now, timeZone)}</span>}
      </button>
      {open && (
        <div className="alert-row__body">
          {text.data ? <pre className="product-text">{text.data.text}</pre> : <p className="fresh">{text.error ? (text.error as Error).message : 'Loading the text'}</p>}
          <div className="row-actions">
            {product.geometry && (
              <button className="button" onClick={onShow}>
                Show on map
              </button>
            )}
            <a className="text-button" href={product.textUrl} target="_blank" rel="noreferrer">
              Open on spc.noaa.gov
            </a>
          </div>
        </div>
      )}
    </li>
  );
}

export default function OutlookScreen() {
  const { home, place, where } = usePlace();
  const now = useNow();
  const tz = usePoint(place).data?.timeZone;

  const [day, setDay] = useState(1);
  const [chosen, setChosen] = useState<Hazard>('cat');
  const hazards = hazardsForDay(day);
  const hazard = hazards.includes(chosen) ? chosen : hazards[0];

  const outlook = useOutlook(day, hazard);
  const week = useWeek(place);
  const allWatches = useWatches();
  const allMds = useDiscussions();
  const allReports = useReports();

  // only what's near the place; one without an outline is kept, since where it is isn't known
  const lat = place?.lat;
  const lon = place?.lon;
  const watchesNear = useMemo(() => {
    if (lat == null || lon == null) return allWatches.data;
    return allWatches.data?.filter((p) => !p.geometry || distanceToKm(p.geometry, lon, lat) <= NEAR_KM);
  }, [allWatches.data, lat, lon]);
  const mdsNear = useMemo(() => {
    if (lat == null || lon == null) return allMds.data;
    return allMds.data?.filter((p) => !p.geometry || distanceToKm(p.geometry, lon, lat) <= NEAR_KM);
  }, [allMds.data, lat, lon]);
  const reportsNear = useMemo(() => {
    if (lat == null || lon == null) return allReports.data;
    return allReports.data?.filter((r) => distanceKm(lat, lon, r.lat, r.lon) <= NEAR_KM);
  }, [allReports.data, lat, lon]);
  const watches = { data: watchesNear, error: allWatches.error };
  const mds = { data: mdsNear, error: allMds.error };
  const reports = { data: reportsNear, error: allReports.error };

  const [show, setShow] = useState({ watches: true, mds: true, reports: true });
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ bounds: [[number, number], [number, number]]; key: string } | null>(null);

  const showOnMap = (key: string, geometry: Geometry | null) => {
    const b = bounds(geometry);
    if (!b) return;
    setFocus({ bounds: b, key: `${key}-${Date.now()}` });
    document.querySelector('.outlook__map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const counts = (reports.data ?? []).reduce(
    (acc, r) => ({ ...acc, [r.kind]: acc[r.kind] + 1 }),
    { tornado: 0, wind: 0, hail: 0 } as Record<ReportKind, number>,
  );
  const products = [...(watches.data ?? []), ...(mds.data ?? [])];
  const o = outlook.data;

  return (
    <div className="outlook">
      <header className="outlook__head">
        <h1 className="screen-title">Outlook</h1>
        <DayStrip week={week.data} selected={day} onSelect={setDay} now={now} timeZone={tz} where={where} />
        {hazards.length > 1 && (
          <Segmented<Hazard>
            legend="Outlook type"
            hideLegend
            name="hazard"
            value={hazard}
            options={hazards.map((h) => [h, HAZARD_NAMES[h]])}
            onChange={setChosen}
          />
        )}
      </header>

      <WxMap className="outlook__map" home={home} place={place} homeZoom={4.6} label="Severe weather outlook map" focus={focus} pageScroll>
        <OutlookLayers outlook={o} />
        <ReportLayer reports={reports.data} visible={show.reports} timeZone={tz} />
        <DiscussionLayer products={mds.data} visible={show.mds} now={now} timeZone={tz} />
        <WatchLayer products={watches.data} visible={show.watches} now={now} timeZone={tz} />
      </WxMap>

      <div className="outlook__details">
        <section className="outlook__summary" aria-labelledby="ol-home-h">
          <h2 id="ol-home-h" className="sr-only">
            At {where}
          </h2>
          {o ? (
            <>
              {place && (
                <>
                  <p className="outlook__home">{atPlace(o, place, where)[0]}</p>
                  <p className="outlook__detail">{atPlace(o, place, where)[1]}</p>
                </>
              )}
              <p className="outlook__valid">
                {HAZARD_NAMES[o.hazard]} outlook, valid {untilTime(o.valid, now, tz)} to {untilTime(o.expires, now, tz)}
              </p>
              <Legend outlook={o} />
              <Freshness at={o.issued} now={now} label={`Issued at ${clockTime(o.issued, tz)},`} staleAfter={day === 1 ? 8 * 60 : 26 * 60} oldAfter={48 * 60} />
              <a className="text-button" href={outlookPage(day)} target="_blank" rel="noreferrer">
                Read SPC’s discussion
              </a>
            </>
          ) : (
            <p className={outlook.error ? 'problem' : 'fresh'}>
              {outlook.error ? `${(outlook.error as Error).message}. Trying again shortly.` : 'Loading the outlook'}
            </p>
          )}
        </section>

        <section className="outlook__section" aria-labelledby="ol-layers-h">
          <h2 id="ol-layers-h" className="section-title">
            On the map, within {NEAR_MILES} miles
          </h2>
          <label className="switch">
            <input type="checkbox" checked={show.watches} onChange={(e) => setShow({ ...show, watches: e.target.checked })} />
            Watches
            <span className="switch__count">{watches.data ? watches.data.length || 'none' : '…'}</span>
          </label>
          <label className="switch">
            <input type="checkbox" checked={show.mds} onChange={(e) => setShow({ ...show, mds: e.target.checked })} />
            Mesoscale discussions
            <span className="switch__count">{mds.data ? mds.data.length || 'none' : '…'}</span>
          </label>
          <label className="switch">
            <input type="checkbox" checked={show.reports} onChange={(e) => setShow({ ...show, reports: e.target.checked })} />
            Storm reports, last 24 hours
            <span className="switch__count">{reports.data ? reports.data.length || 'none' : '…'}</span>
          </label>
          {reports.data && reports.data.length > 0 && (
            <ul className="report-key">
              {(['tornado', 'wind', 'hail'] as const).map((k) => (
                <li key={k}>
                  <span className="report-key__dot" style={{ background: REPORT_COLORS[k] }} aria-hidden="true" />
                  {counts[k]} {k === 'tornado' ? 'tornado' : k}
                </li>
              ))}
            </ul>
          )}
          {(watches.error || mds.error || reports.error) && (
            <p className="problem">
              {[watches.error, mds.error, reports.error]
                .filter(Boolean)
                .map((e) => (e as Error).message)
                .join('. ')}
            </p>
          )}
        </section>

        <section className="outlook__section" aria-labelledby="ol-active-h">
          <h2 id="ol-active-h" className="section-title">
            Active watches and discussions
          </h2>
          {watches.data && mds.data && products.length === 0 && (
            <p className="fresh">
              No watches or mesoscale discussions within {NEAR_MILES} miles of {where}.
            </p>
          )}
          {products.length > 0 && (
            <ul className="alert-list">
              {products.map((p) => {
                const key = `${p.kind}-${p.number}`;
                return (
                  <ProductRow
                    key={key}
                    product={p}
                    open={open === key}
                    onToggle={() => setOpen(open === key ? null : key)}
                    onShow={() => showOnMap(key, p.geometry as Geometry | null)}
                    now={now}
                    timeZone={tz}
                  />
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

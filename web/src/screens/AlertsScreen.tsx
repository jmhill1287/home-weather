import { useState } from 'react';
import { AlertRow } from '../components/AlertRow';
import { Freshness } from '../components/Freshness';
import { milesFrom, rankAlerts, shortArea, type AlertView } from '../data/alerts';
import { useAlerts, usePoint, useWarnings, useWatches } from '../data/queries';
import { bounds } from '../lib/geo';
import { useNow } from '../lib/hooks';
import { usePlace } from '../lib/settings';
import { WarningLayer, WatchLayer } from '../map/layers';
import { WxMap } from '../map/WxMap';
import './outlook.css';

const NEAR_MILES = 100;


export default function AlertsScreen() {
  const { home, place, where } = usePlace();
  const now = useNow();
  const point = usePoint(place);
  const tz = point.data?.timeZone;

  const homeAlerts = useAlerts(place);
  const warnings = useWarnings();
  const watches = useWatches();

  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ bounds: [[number, number], [number, number]]; key: string } | null>(null);

  const forHome = rankAlerts(homeAlerts.data?.alerts ?? []);
  const homeIds = new Set(forHome.map((v) => v.alert.id));

  const milesFromHome = (v: AlertView) => (place ? milesFrom(v, place) : Infinity);
  const near = rankAlerts((warnings.data?.alerts ?? []).filter((a) => !homeIds.has(a.id))).filter(
    (v) => milesFromHome(v) <= NEAR_MILES,
  );

  const toggle = (id: string) => setOpen(open === id ? null : id);
  const showOnMap = (v: AlertView) => {
    const b = bounds(v.alert.geometry);
    if (!b) return;
    setFocus({ bounds: b, key: `${v.alert.id}-${Date.now()}` });
    document.querySelector('.alerts__map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const row = (v: AlertView, where?: string) => (
    <AlertRow
      key={v.alert.id}
      view={v}
      open={open === v.alert.id}
      onToggle={() => toggle(v.alert.id)}
      now={now}
      timeZone={tz}
      where={where}
      actions={
        v.alert.geometry ? (
          <div className="row-actions">
            <button className="button" onClick={() => showOnMap(v)}>
              Show on map
            </button>
          </div>
        ) : undefined
      }
    />
  );

  const errors = [homeAlerts.error, warnings.error].filter(Boolean) as Error[];

  return (
    <div className="alerts">
      <header className="alerts__head">
        <h1 className="screen-title">Alerts</h1>
        <Freshness
          at={homeAlerts.dataUpdatedAt ? new Date(homeAlerts.dataUpdatedAt) : undefined}
          now={now}
          label="Checked"
          staleAfter={5}
          oldAfter={15}
        />
        {errors.length > 0 && <p className="problem">{errors.map((e) => e.message).join('. ')}. Trying again every minute.</p>}
      </header>

      <WxMap className="alerts__map" home={home} place={place} homeZoom={6} label="Map of active warnings and watches" focus={focus} pageScroll>
        <WatchLayer products={watches.data} visible now={now} timeZone={tz} />
        <WarningLayer alerts={warnings.data?.alerts} now={now} timeZone={tz} />
      </WxMap>

      <div className="alerts__details">
        <section className="alerts__summary" aria-labelledby="al-home-h">
          <h2 id="al-home-h" className="section-title">
            For {where} {forHome.length > 0 && <span className="count">{forHome.length}</span>}
          </h2>
          {homeAlerts.data && forHome.length === 0 && <p className="fresh">No alerts for {where}.</p>}
          {forHome.length > 0 && <ul className="alert-list">{forHome.map((v) => row(v))}</ul>}
        </section>

        <section className="alerts__summary" aria-labelledby="al-near-h">
          <h2 id="al-near-h" className="section-title">
            Warnings within {NEAR_MILES} miles {near.length > 0 && <span className="count">{near.length}</span>}
          </h2>
          {warnings.data && near.length === 0 && <p className="fresh">No warnings within {NEAR_MILES} miles of {where}.</p>}
          {near.length > 0 && (
            <ul className="alert-list">
              {near.map((v) => row(v, `${Math.max(1, Math.round(milesFromHome(v)))} mi from ${where}. ${shortArea(v.alert.areaDesc)}`))}
            </ul>
          )}
        </section>

      </div>
    </div>
  );
}

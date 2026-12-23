// Storm cells with their past and forecast tracks, tornado vortex signatures (red
// triangles, on the storm that has one) and mesocyclones (yellow circles, thicker for
// stronger rotation), drawn over the radar.
import { useMemo } from 'react';
import { clockTime } from '../lib/format';
import type { WindUnit } from '../lib/settings';
import { kmhToUnit, WIND_LABEL } from '../lib/format';
import { GeoLayer, type FeatureCollection } from '../map/GeoLayer';
import type { StormProduct } from './level3';
import { approach, detailLines, findCell, motion, rotationText, stormLayers } from './storms';

const MESO = '#ffd400';
const NEAR_HOME_KM = 16; // about 10 miles

interface Props {
  tracks: StormProduct | undefined;
  /** the table of storms: tornado vortex signatures, and each storm's hail, height and rotation */
  tvs: StormProduct | undefined;
  meso: StormProduct | undefined;
  /** the place on screen (home, or another place being looked at) */
  place: { lat: number; lon: number } | null;
  where: string;
  wind: WindUnit;
  timeZone?: string;
  visible: boolean;
}

export function StormLayer({ tracks, tvs, meso, place, where, wind, timeZone, visible }: Props) {
  const layers = useMemo(() => stormLayers(tracks, tvs, meso), [tracks, tvs, meso]);
  const fc = (x: unknown) => x as FeatureCollection;

  const describeCell = (id: string) => {
    const cell = findCell(tracks, id);
    if (!cell || !tracks) return null;
    const m = motion(cell);
    const parts: string[] = [];
    if (m) parts.push(`Moving ${m.toward} at ${Math.round(kmhToUnit(m.kmh, wind))} ${WIND_LABEL[wind]}`);
    if (place) {
      const near = approach(cell, tracks, place);
      if (near && near.km <= NEAR_HOME_KM) {
        const when = new Date(tracks.time.getTime() + near.minutes * 60_000);
        const miles = Math.max(1, Math.round(near.km / 1.609344));
        parts.push(`Forecast to pass about ${miles} mi from ${where} around ${clockTime(when, timeZone)} (estimate)`);
      }
    }
    if (!parts.length) parts.push('No forecast track');
    const details = tvs?.details?.get(id);
    if (details) parts.push(...detailLines(details));
    return { title: `Storm ${id}`, detail: parts.join('\n'), color: '#f4f2ee' };
  };

  return (
    <>
      <GeoLayer
        id="storm-past"
        data={fc(layers.past)}
        visible={visible}
        line={{ 'line-color': 'rgba(244,242,238,0.55)', 'line-width': 1.5, 'line-dasharray': [1, 2] }}
      />
      <GeoLayer
        id="storm-forecast"
        data={fc(layers.forecast)}
        visible={visible}
        line={{ 'line-color': '#f4f2ee', 'line-width': 2 }}
      />
      <GeoLayer
        id="storm-ticks"
        data={fc(layers.ticks)}
        visible={visible}
        circle={{ 'circle-radius': 2.5, 'circle-color': '#f4f2ee', 'circle-stroke-color': '#2a3042', 'circle-stroke-width': 1 }}
      />
      <GeoLayer
        id="storm-meso"
        data={fc(layers.meso)}
        visible={visible}
        line={{ 'line-color': MESO, 'line-width': ['interpolate', ['linear'], ['get', 'rank'], 5, 2, 15, 6] }}
        describe={(f) => {
          const { diameterKm, rank, spinKmh } = f.properties;
          const spin = spinKmh ? `, turning at up to ${Math.round(kmhToUnit(Number(spinKmh), wind))} ${WIND_LABEL[wind]}` : '';
          return {
            title: 'Mesocyclone',
            detail: `${rank ? `${rotationText(Number(rank))}\n` : ''}About ${Math.round(Number(diameterKm) / 1.609344)} mi wide${spin}`,
            color: MESO,
          };
        }}
      />
      <GeoLayer
        id="storm-cells"
        data={fc(layers.cells)}
        visible={visible}
        circle={{ 'circle-radius': 4, 'circle-color': '#f4f2ee', 'circle-stroke-color': '#2a3042', 'circle-stroke-width': 1.5 }}
        symbol={{
          layout: {
            'text-field': ['get', 'id'],
            'text-font': ['Noto Sans Regular'],
            'text-size': 12,
            'text-offset': [0, 1.1],
            'text-anchor': 'top',
            'text-allow-overlap': false,
          },
          paint: { 'text-color': '#f4f2ee', 'text-halo-color': '#2a3042', 'text-halo-width': 1.5 },
        }}
        describe={(f) => describeCell(String(f.properties.id))}
      />
      <GeoLayer
        id="storm-tvs"
        data={fc(layers.tvs)}
        visible={visible}
        symbol={{
          layout: { 'icon-image': ['get', 'kind'], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': 1 },
        }}
        describe={(f) => ({
          title: f.properties.kind === 'etvs' ? 'Elevated tornado vortex signature' : 'Tornado vortex signature',
          detail: `Strong rotation, but not a confirmed tornado. It can be 5 to 10 miles from the triangle, which marks the middle of storm ${f.properties.id}.`,
          color: '#ff2020',
        })}
      />
    </>
  );
}

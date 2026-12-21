import { useState, type CSSProperties } from 'react';
import { conditionLabel } from '../data/forecast/conditions';
import { localParts } from '../data/forecast/days';
import { hoursOfDay, type Everyday, type EverydayDay } from '../data/forecast/everyday';
import type { HalfDay, HourWx } from '../data/forecast/types';
import { chanceText, clockTime, convertWindText, cToUnit, hourLabel, rainAmount, snowAmount, temp } from '../lib/format';
import type { Settings } from '../lib/settings';
import { tempColor } from '../lib/tempColor';
import { Freshness } from './Freshness';
import { WxIcon } from './WxIcon';

export function Loading({ error, what }: { error: Error | null; what: string }) {
  return <p className={error ? 'problem' : 'fresh'}>{error ? `${error.message}. Trying again shortly.` : `Loading ${what}`}</p>;
}

// ── hours ─────────────────────────────────────────────────────────────────

/** A day's hours in a row that scrolls, under its 10-day line. */
function HourCells({ hours, settings, now, timeZone }: { hours: HourWx[]; settings: Settings; now: Date; timeZone: string }) {
  const current = now.getTime() - 3_600_000;
  return (
    <ol className="hourly__list">
      {hours.map((h, i) => {
        const isNow = i === 0 && h.time.getTime() > current && h.time.getTime() <= now.getTime();
        const midnight = localParts(h.time, timeZone).hour === 0;
        const chance = chanceText(h.precipChance);
        return (
          <li key={h.time.getTime()} className={`hourly__hour${isNow ? ' hourly__hour--now' : ''}`}>
            <span className={`hourly__time${midnight ? ' hourly__time--day' : ''}`}>
              {isNow ? 'Now' : midnight ? h.time.toLocaleDateString('en-US', { weekday: 'short', timeZone }) : hourLabel(h.time, timeZone)}
            </span>
            <WxIcon condition={h.condition} isDay={h.isDay} />
            <span className="hourly__temp">{temp(h.tempC == null ? null : cToUnit(h.tempC, settings.temp))}</span>
            <span className="hourly__rain">
              {chance ?? <span aria-hidden="true">&nbsp;</span>}
              {chance && <span className="sr-only"> chance of precipitation</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ── days ──────────────────────────────────────────────────────────────────

function dayName(d: EverydayDay, i: number, now: Date, timeZone: string) {
  if (i === 0 && d.date === localParts(now, timeZone).date) return 'Today';
  return new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
}

/** One half of a day's sky: its icon, with its chance of rain or snow under it. */
function SkyHalf({ half, isDay }: { half: HalfDay | null; isDay: boolean }) {
  const chance = chanceText(half?.precipChance ?? null);
  const label = half?.condition ? conditionLabel(half.condition, isDay) : null;
  return (
    <span className="daily__half">
      <WxIcon condition={half?.condition ?? null} isDay={isDay} labelled={false} />
      {chance && (
        <span className="daily__rain" aria-hidden="true">
          {chance}
        </span>
      )}
      {label && (
        <span className="sr-only">
          {isDay ? 'Day' : 'Night'}: {label}
          {chance ? `, ${chance} chance of precipitation` : ''}.
        </span>
      )}
    </span>
  );
}

/** "Sunny, then thunderstorms at night" for a day without NWS's own words. */
function skyWords(d: EverydayDay) {
  const day = d.daytime?.condition;
  const night = d.night?.condition;
  if (day && night && day !== night) return `${conditionLabel(day)}, then ${conditionLabel(night, false).toLowerCase()} at night`;
  return d.condition ? conditionLabel(d.condition) : null;
}

function DayDetail({ d, e, settings, now }: { d: EverydayDay; e: Everyday; settings: Settings; now: Date }) {
  const t = (c: number | null) => temp(c == null ? null : cToUnit(c, settings.temp));
  const hours = hoursOfDay(e.hours, d.date, e.timeZone).filter((h) => h.time.getTime() > now.getTime() - 3_600_000);
  const facts = [
    d.precipMm != null && d.precipMm >= 0.1 && `Rain ${rainAmount(d.precipMm, settings.temp)}`,
    d.snowCm != null && d.snowCm >= 0.1 && `Snow ${snowAmount(d.snowCm, settings.temp)}`,
    d.uvIndex != null && `UV index ${Math.round(d.uvIndex)}`,
    d.sunrise && `Sunrise ${clockTime(d.sunrise, e.timeZone)}`,
    d.sunset && `Sunset ${clockTime(d.sunset, e.timeZone)}`,
  ].filter(Boolean);

  return (
    <div className="daily__detail">
      {d.text ? (
        d.text.split('\n').map((line) => {
          const [name, ...rest] = line.split(': ');
          return (
            <p key={line}>
              {rest.length ? (
                <>
                  <strong>{name}:</strong> {convertWindText(rest.join(': '), settings.wind)}
                </>
              ) : (
                convertWindText(line, settings.wind)
              )}
            </p>
          );
        })
      ) : (
        <p>
          {skyWords(d) && `${skyWords(d)}. `}High {t(d.hiC)}, low {t(d.loC)}
          {d.precipChance != null && d.precipChance >= 10 ? `, ${Math.round(d.precipChance)}% chance of precipitation` : ''}.
        </p>
      )}
      {facts.length > 0 && <p className="daily__facts">{facts.join(' · ')}</p>}
      {hours.length > 0 && <HourCells hours={hours} settings={settings} now={now} timeZone={e.timeZone} />}
    </div>
  );
}

interface DailyProps {
  e: Everyday | null;
  updated: Date | undefined;
  bestFetched: Date | undefined;
  /** for the dot on today's bar */
  currentC: number | null | undefined;
  error: Error | null;
  settings: Settings;
  now: Date;
}

export function DailyList({ e, updated, bestFetched, currentC, error, settings, now }: DailyProps) {
  const [open, setOpen] = useState<string | null>(null);
  const days = e?.days ?? [];
  const title = `${days.length || 10} days`;
  if (!e || !days.length) {
    return (
      <section className="daily" aria-labelledby="daily-h">
        <h2 id="daily-h" className="section-title">{title}</h2>
        <Loading error={error} what="the forecast" />
      </section>
    );
  }

  const t = (c: number | null) => (c == null ? null : cToUnit(c, settings.temp));
  const all = days.flatMap((d) => [d.hiC, d.loC]).filter((x): x is number => x != null);
  if (currentC != null) all.push(currentC);
  const min = Math.min(...all);
  const span = Math.max(1, Math.max(...all) - min);
  const pct = (c: number) => ((c - min) / span) * 100;
  const fromOpenMeteo = days.filter((d) => d.source === 'openmeteo');
  const allOpenMeteo = days[0].source === 'openmeteo';

  return (
    <section className="daily" aria-labelledby="daily-h">
      <h2 id="daily-h" className="section-title">{title}</h2>
      <ul className="daily__list">
        {days.map((d, i) => {
          const lo = d.loC ?? d.hiC!;
          const hi = d.hiC ?? d.loC!;
          const isOpen = open === d.date;
          const chance = chanceText(d.precipChance);
          const showDot = i === 0 && currentC != null && d.date === localParts(now, e.timeZone).date;
          return (
            <li key={d.date} className="daily__item">
              <button className="daily__row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : d.date)}>
                <span className="daily__name">{dayName(d, i, now, e.timeZone)}</span>
                {d.daytime || d.night ? (
                  <span className="daily__sky daily__sky--halves">
                    <SkyHalf half={d.daytime} isDay />
                    <SkyHalf half={d.night} isDay={false} />
                  </span>
                ) : (
                  <span className="daily__sky">
                    <WxIcon condition={d.condition} />
                    {chance && (
                      <span className="daily__rain">
                        {chance}
                        <span className="sr-only"> chance of precipitation</span>
                      </span>
                    )}
                  </span>
                )}
                <span className="daily__lo">
                  <span className="sr-only">Low </span>
                  {d.loC != null ? temp(t(d.loC)) : ''}
                </span>
                <span className="daily__bar" aria-hidden="true">
                  <span
                    className="daily__fill"
                    style={
                      {
                        left: `${pct(lo)}%`,
                        right: `${100 - pct(hi)}%`,
                        '--lo': tempColor(lo),
                        '--hi': tempColor(hi),
                      } as CSSProperties
                    }
                  />
                  {showDot && <span className="daily__now" style={{ left: `${pct(currentC!)}%` }} />}
                </span>
                <span className="daily__hi">
                  <span className="sr-only">High </span>
                  {d.hiC != null ? temp(t(d.hiC)) : ''}
                </span>
              </button>
              {isOpen && <DayDetail d={d} e={e} settings={settings} now={now} />}
            </li>
          );
        })}
      </ul>
      {updated && <Freshness at={updated} now={now} label="Updated" staleAfter={6 * 60} oldAfter={18 * 60} />}
      {allOpenMeteo && <p className="fresh">NWS forecast unavailable, showing Open-Meteo’s.</p>}
      {fromOpenMeteo.length > 0 && (
        <Freshness
          at={bestFetched}
          now={now}
          label={allOpenMeteo ? 'Updated' : `Last ${fromOpenMeteo.length === 1 ? 'day' : `${fromOpenMeteo.length} days`} updated`}
          staleAfter={60}
          oldAfter={6 * 60}
        />
      )}
      {error && <p className="problem">Latest update failed: {error.message}</p>}
    </section>
  );
}

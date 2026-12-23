// Storm relative velocity: the radar's velocity with the storms' own motion taken out,
// so rotation stands out from the wind that carries the storms along.
//
// The motion is the one the radar computes for its own storm relative product (N0S):
// the average of the storm cells it is tracking. That product is 1 km and 16 colors, so
// only its motion is used; the winds come from the full-resolution velocity scan.
//
// Pure functions only, so the same code runs in the worker and in tests under Node.
import { RANGE_FOLDED, type Level3 } from './level3';

/** The average motion of the storms a radar is tracking. */
export interface MeanMotion {
  /** compass bearing they're moving toward */
  bearing: number;
  kmh: number;
}

export interface TimedMotion {
  /** start of the volume scan it was computed from */
  time: Date;
  /** null when no storms were being tracked */
  motion: MeanMotion | null;
}

const toRad = Math.PI / 180;
/** Tracking can drop out for a scan or two; past this, there are no storms to measure against. */
const TRACKING_GAP_MS = 15 * 60_000;

/** The motion for a scan: the newest one issued by then, else the first one after. */
export function motionAt(motions: TimedMotion[], time: Date): MeanMotion | null {
  const tracked = motions.filter((m) => m.motion).sort((a, b) => a.time.getTime() - b.time.getTime());
  const before = tracked.filter((m) => m.time.getTime() <= time.getTime()).at(-1);
  return (before ?? tracked[0])?.motion ?? null;
}

/** Whether the radar was tracking storms as of its newest velocity scan, allowing for a short gap. */
export function tracking(motions: TimedMotion[], newestScan: Date): boolean {
  return motions.some((m) => m.motion && newestScan.getTime() - m.time.getTime() <= TRACKING_GAP_MS);
}

/** The same scan with the storms' motion along each radial subtracted. Values stay in m/s, away positive. */
export function stormRelative(l3: Level3, motion: MeanMotion): Level3 {
  const speed = motion.kmh / 3.6;
  let fastest = 0;
  for (const v of l3.lut) if (!Number.isNaN(v)) fastest = Math.max(fastest, Math.abs(v));
  // 254 levels have to hold the source's range plus the storms' speed, so the steps are a
  // little coarser than its 0.5 m/s: about 0.7 for storms moving at 60 mph
  const step = (fastest + speed) / 126;
  const ZERO = 129;
  const lut = new Float32Array(256).fill(NaN);
  for (let level = 2; level < 256; level++) lut[level] = (level - ZERO) * step;

  const levels = new Uint8Array(l3.levels.length);
  const shifted = new Uint8Array(256); // this radial's old level → new level
  shifted[RANGE_FOLDED] = RANGE_FOLDED;
  for (let r = 0; r < l3.nradials; r++) {
    const azimuth = l3.startAz[r] + l3.widthAz[r] / 2;
    const along = speed * Math.cos((azimuth - motion.bearing) * toRad);
    for (let level = 2; level < 256; level++) {
      const v = l3.lut[level];
      shifted[level] = Number.isNaN(v) ? 0 : Math.round((v - along) / step) + ZERO;
    }
    for (let i = r * l3.nbins; i < (r + 1) * l3.nbins; i++) levels[i] = shifted[l3.levels[i]];
  }
  return { ...l3, levels, lut };
}

/// <reference lib="webworker" />
// Fetches and decodes radar data off the main thread so the map keeps moving:
//   'scan': one Level 3 file
//   'live': the newest lowest-tilt sweep from the Level 2 chunks feed
//   'relative': a velocity scan already decoded, with the storms' motion taken out
import { bunzip2 } from './bzip2';
import type { Moment } from './level2';
import { parseLevel3, type Level3 } from './level3';
import { liveSweep } from './live';
import { buildMesh } from './mesh';
import { stormRelative, type MeanMotion } from './relative';

export type WorkerRequest =
  | { id: number; kind: 'scan'; url: string }
  | { id: number; kind: 'live'; site: string; moment: Moment }
  | { id: number; kind: 'relative'; key: string; l3: Level3; motion: MeanMotion };

// values the color scales draw transparent; leaving them out of the mesh saves memory
const MIN_VALUE: Record<number, number> = { 153: 5, 94: 5, 161: 0.2 };

const scope = self as unknown as DedicatedWorkerGlobalScope;
// the last live sweep sent per site and moment, so unchanged sweeps aren't re-sent
const sentLive = new Map<string, string>();

function send(id: number, key: string, l3: Level3) {
  const mesh = buildMesh(l3, MIN_VALUE[l3.product] ?? -Infinity);
  // the live sweep stays cached in this worker, so post copies of its arrays
  const levels = l3.levels.slice();
  const out = { ...l3, levels, startAz: l3.startAz.slice(), widthAz: l3.widthAz.slice(), lut: l3.lut.slice() };
  scope.postMessage({ id, ok: true, key, l3: out, mesh }, [
    mesh.positions.buffer,
    mesh.levels.buffer,
    out.levels.buffer,
    out.startAz.buffer,
    out.widthAz.buffer,
    out.lut.buffer,
  ]);
}

scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    if (req.kind === 'scan') {
      const response = await fetch(req.url);
      if (!response.ok) throw new Error(`Radar file returned ${response.status}`);
      const l3 = parseLevel3(new Uint8Array(await response.arrayBuffer()), (data) => bunzip2(data));
      send(req.id, req.url, l3);
    } else if (req.kind === 'relative') {
      send(req.id, req.key, stormRelative(req.l3, req.motion));
    } else {
      const live = await liveSweep(req.site, req.moment, (data) => bunzip2(data));
      const slot = `${req.site}:${req.moment}`;
      if (!live) scope.postMessage({ id: req.id, ok: true, empty: true });
      else if (sentLive.get(slot) === live.key) scope.postMessage({ id: req.id, ok: true, same: true, key: live.key });
      else {
        sentLive.set(slot, live.key);
        send(req.id, live.key, live.sweep);
      }
    }
  } catch (err) {
    scope.postMessage({ id: req.id, ok: false, error: (err as Error).message });
  }
};

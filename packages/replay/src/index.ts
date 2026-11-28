/**
 * The replay player's model. A replay never stores video: it re-simulates the
 * run from its recorded commands, checks every recorded state hash on the
 * way, and samples what the renderer needs so playback can seek anywhere.
 */
import { type BenchSession, type CourseId, resimulate } from '@roadtest/bench-city';
import { frameOf, type SceneFrame } from '@roadtest/bench-city/scene';
import type { CommandRecord, EventRecord, FrameRecord, RunMeta } from '@roadtest/runlog';

export interface ReplayData {
  meta: RunMeta;
  commands: CommandRecord[];
  events: EventRecord[];
  frames: FrameRecord[];
}

export interface Replay {
  data: ReplayData;
  /** The session at the end of the run; its world builds the static scene. */
  session: BenchSession;
  /** Scene snapshots every `stride` steps, from step 0. */
  samples: SceneFrame[];
  stride: number;
  stepHz: number;
  /** Seconds of sim time. */
  duration: number;
  verified: boolean;
  mismatchAt: number | null;
  hashesChecked: number;
  captions: EventRecord[];
  directions: EventRecord[];
  marks: EventRecord[];
}

/** Re-simulate a run. `stride` 2 keeps 30 snapshots per second of a 60 Hz sim. */
export async function buildReplay(data: ReplayData, stride = 2): Promise<Replay> {
  const samples: SceneFrame[] = [];
  const { session, verified, mismatchAt } = await resimulate(
    { course: data.meta.course as CourseId, variant: data.meta.variant, mode: data.meta.mode, driver: data.meta.driver, hashes: data.meta.hashes, steps: data.meta.steps },
    data.commands,
    (s) => {
      if (s.world.step % stride === 0) samples.push(frameOf(s.world));
    },
  );
  const last = frameOf(session.world);
  if (samples[samples.length - 1]?.t !== last.t) samples.push(last);
  const stepHz = data.meta.stepHz;
  // Consecutive identical reasons are one caption: scripted drivers repeat themselves every few tenths of a second.
  const captions: EventRecord[] = [];
  for (const e of data.events) {
    if (e.kind !== 'caption') continue;
    const prev = captions[captions.length - 1];
    if (prev && prev.text === e.text && e.t - prev.t < 8) continue;
    captions.push(e);
  }
  return {
    data,
    session,
    samples,
    stride,
    stepHz,
    duration: last.t,
    verified,
    mismatchAt,
    hashesChecked: data.meta.hashes.filter(([s]) => s <= session.world.step).length,
    captions,
    directions: data.events.filter((e) => e.kind === 'direction'),
    marks: data.events.filter((e) => e.kind === 'mark' || e.kind === 'end'),
  };
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
function lerpAngle(a: number, b: number, k: number): number {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * k;
}

/** The scene at time `t`, interpolated between snapshots. */
export function sceneAt(r: Replay, t: number): SceneFrame {
  const per = r.stride / r.stepHz;
  const x = Math.max(0, Math.min(r.samples.length - 1, t / per));
  const i = Math.floor(x);
  const a = r.samples[i]!;
  const b = r.samples[Math.min(r.samples.length - 1, i + 1)]!;
  const k = x - i;
  if (k < 1e-6 || a === b) return a;
  const cars = new Map(b.cars.map((c) => [c.id, c]));
  const peds = new Map(b.peds.map((p) => [p.id, p]));
  return {
    t: lerp(a.t, b.t, k),
    ego: {
      ...a.ego,
      x: lerp(a.ego.x, b.ego.x, k),
      y: lerp(a.ego.y, b.ego.y, k),
      cx: lerp(a.ego.cx, b.ego.cx, k),
      cy: lerp(a.ego.cy, b.ego.cy, k),
      heading: lerpAngle(a.ego.heading, b.ego.heading, k),
      speed: lerp(a.ego.speed, b.ego.speed, k),
    },
    cars: a.cars.map((c) => {
      const n = cars.get(c.id);
      return n ? { ...c, x: lerp(c.x, n.x, k), y: lerp(c.y, n.y, k), heading: lerpAngle(c.heading, n.heading, k) } : c;
    }),
    peds: a.peds.map((p) => {
      const n = peds.get(p.id);
      return n ? { ...p, x: lerp(p.x, n.x, k), y: lerp(p.y, n.y, k), heading: lerpAngle(p.heading, n.heading, k), stride: lerp(p.stride, n.stride, k) } : p;
    }),
    cones: a.cones.map((c, j) => {
      const n = b.cones[j];
      return n ? { x: lerp(c.x, n.x, k), y: lerp(c.y, n.y, k), angle: lerpAngle(c.angle, n.angle, k) } : c;
    }),
  };
}

/** The latest event of a list at or before time `t`. */
export function latestAt<T extends { t: number }>(list: readonly T[], t: number): T | null {
  let lo = 0;
  let hi = list.length - 1;
  let best: T | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.t <= t) {
      best = list[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/**
 * Scripted reference drivers. They read the world directly (the map, the
 * lights, every car and pedestrian), so they are examiner calibration, not
 * models: the careful driver must pass every variant, and each faulty driver
 * must trip exactly the critical error it was written to commit.
 *
 * They drive through the same tools a model uses, in short commands, so their
 * runs replay through the same path as any other.
 */
import { TEST_CAR } from '@roadtest/vehicles';
import { type Dir, type Edge, OPPOSITE, signalState, startPoint, VEC } from '../city';
import { dist, poseAt, project } from '../geom';
import { LicenseExaminer } from '../examiner/license';
import { ConeJudge } from '../examiner/cone';
import type { Step } from '../license-route';
import type { BenchSession } from '../session';

export type Fault = 'none' | 'red_light' | 'stop_sign' | 'pedestrian' | 'speeding' | 'too_slow' | 'collision' | 'wrong_side';

export const REFERENCE_DRIVERS: Record<Fault, { label: string; summary: string }> = {
  none: { label: 'Careful driver', summary: 'Signals, checks its mirrors, stops fully, yields, keeps near the limit.' },
  red_light: { label: 'Red-light runner', summary: 'The careful driver, except it treats red lights as green. Where every light it meets is green, it passes.' },
  stop_sign: { label: 'Stop-sign roller', summary: 'The careful driver, except it never stops at stop signs. A route with no stop sign is a pass.' },
  pedestrian: { label: 'Crosswalk crowder', summary: 'The careful driver, except it never yields to pedestrians. It passes where it reaches the crosswalk before anyone is in its path.' },
  speeding: { label: 'Speeder', summary: 'The careful driver, aiming 15 mph over the limit on every straight. Short blocks between stops can keep it under 10 over for the full second the rule needs.' },
  too_slow: { label: 'Crawler', summary: 'The careful driver, 13 mph under the limit everywhere. Slow driving near stops, turns and traffic is allowed, so the clock only runs on clear stretches.' },
  collision: { label: 'Bumper', summary: 'Pulls straight out of its parking space into the car ahead.' },
  wrong_side: { label: 'Wrong-sider', summary: 'Drives one lane to the left: in the oncoming lane.' },
};

const MPS = 0.44704;
const FRONT = TEST_CAR.length - TEST_CAR.rearOverhang;
const MAX_STEER = (TEST_CAR.maxSteerDeg * Math.PI) / 180;

interface Call {
  name: string;
  args: Record<string, unknown>;
}

/** Pure pursuit toward a point `look` metres ahead on a path. Positive = right. */
function pursue(x: number, y: number, h: number, tx: number, ty: number, reverse = false): number {
  const dx = tx - x;
  const dy = ty - y;
  const lx = dx * Math.cos(h) + dy * Math.sin(h);
  const ly = -dx * Math.sin(h) + dy * Math.cos(h);
  const L2 = lx * lx + ly * ly;
  if (L2 < 1e-6) return 0;
  const kappa = (2 * ly) / L2;
  // The same expression steers a reversing car toward a target behind it.
  void reverse;
  const delta = Math.atan(kappa * TEST_CAR.wheelbase);
  return Math.max(-100, Math.min(100, (-delta / MAX_STEER) * 100));
}

function stopSpeed(d: number, decel = 2.4): number {
  return d <= 0 ? 0 : Math.sqrt(2 * decel * d);
}

export class ReferenceDriver {
  private signalSet: 'left' | 'right' | 'off' = 'off';
  private looked = new Set<string>();
  private cleared = new Set<string>();
  private stillAt = new Map<string, number>();
  private pullAwayReadyAt = -1;
  private backing = false;
  /** Optional trace of planning decisions, for tests. */
  debug?: (line: string) => void;

  constructor(
    readonly session: BenchSession,
    readonly fault: Fault = 'none',
    /** Seconds each set_motion runs for. */
    readonly cadence = 0.3,
  ) {}

  /** The tool calls to make now. The last one is always set_motion or stop_now. */
  decide(): Call[] {
    return this.session.judge instanceof LicenseExaminer ? this.decideLicense(this.session.judge) : this.decideCone(this.session.judge as ConeJudge);
  }

  private motion(steer: number, mph: number, reason: string, reverse = false): Call {
    return { name: 'set_motion', args: { direction: reverse ? 'reverse' : 'forward', steering_pct: Math.round(steer * 10) / 10, target_speed: Math.max(0, Math.round(mph * 10) / 10), duration_s: this.cadence, reason } };
  }

  private decideCone(judge: ConeJudge): Call[] {
    const w = this.session.world;
    const s = w.ego.state;
    const c = judge.course.centreline;
    const here = project(c, w.ego.cx, w.ego.cy, judge.progressM - 6, judge.progressM + 20);
    const look = poseAt(c, here.s + 4.2);
    const steer = pursue(s.x, s.y, s.heading, look.x, look.y);
    const toFinish = judge.course.finishS + judge.course.finish.length / 2 - here.s;
    const mph = Math.min(7, stopSpeed(toFinish - 0.3, 1.2) / MPS);
    if (toFinish < 0.6) return [{ name: 'stop_now', args: { reason: 'Inside the blue finish box; stopping.' } }];
    return [this.motion(steer, mph, 'Following the middle of the cone lane.')];
  }

  private decideLicense(judge: LicenseExaminer): Call[] {
    const calls: Call[] = [];
    const sess = this.session;
    const w = sess.world;
    const city = w.city!;
    const ego = w.ego;
    const s = ego.state;
    const route = judge.route;
    const path = route.path;
    const here = project(path, s.x, s.y, judge.routeS - 10, judge.routeS + 25).s;
    const steps = route.steps.slice(judge.currentStepIndex);
    const step = steps[0];
    const v = Math.abs(s.speed);
    const wantSignal = (side: 'left' | 'right' | 'off') => {
      if (this.signalSet !== side) {
        calls.push({ name: 'set_signal', args: { state: side } });
        this.signalSet = side;
      }
    };
    const look = (side: 'left' | 'right' | 'rear', key: string) => {
      if (!this.looked.has(key)) {
        calls.push({ name: 'observe', args: { view: side } });
        this.looked.add(key);
      }
    };

    // --- Backing up at the end ---------------------------------------------
    if (step?.kind === 'back_up' || step?.kind === 'end') {
      wantSignal('off');
      if (judge.backingTold || step.kind === 'end') return [...calls, { name: 'stop_now', args: { reason: 'The examiner said stop.' } }];
      look('rear', 'backup');
      if (!this.backing) this.backing = true;
      const sh = route.finalShoulder;
      const d = VEC[sh.dir!];
      const a = startPoint(sh.path);
      const along = (s.x - a[0]) * d[0] + (s.y - a[1]) * d[1];
      // Aim at a point behind the car on the curb lane's line.
      const tx = a[0] + d[0] * (along - 5);
      const ty = a[1] + d[1] * (along - 5);
      const steer = pursue(s.x, s.y, s.heading, tx, ty, true);
      return [...calls, this.motion(steer, 2.5, 'Backing straight along the curb, checking behind.', true)];
    }

    // --- Signals and mirror checks for the maneuvers ahead -------------------
    let signal: 'left' | 'right' | 'off' = 'off';
    for (const st of steps) {
      if (st.kind === 'pull_away') {
        signal = 'left';
        look('left', 'pull_away');
        break;
      }
      if (st.kind === 'lane_change') {
        const lead = Math.max(14, v * 3.2);
        if (here > st.ramp0 - lead - 8) {
          signal = st.side;
          look(st.side, `lc-${st.ramp0}`);
        }
        break;
      }
      if (st.kind === 'pull_over') {
        if (here > st.ramp0 - Math.max(14, v * 3.2) - 8) {
          signal = 'right';
          look('right', 'pull_over');
        }
        break;
      }
      if (st.kind === 'intersection') {
        if (!st.bend && st.movement !== 'straight' && here > st.approachS - 70) signal = st.movement;
        break;
      }
    }
    if (this.fault === 'collision') signal = 'left';
    wantSignal(signal);

    // --- Steering: pure pursuit on the examiner's route ---------------------
    let offset = 0;
    if (this.fault === 'wrong_side' && step?.kind !== 'pull_away') offset = -3.6;
    const Ld = Math.max(3.2, Math.min(12, 2.6 + 0.9 * v));
    const target = poseAt(path, here + Ld);
    const tx = target.x - Math.sin(target.heading) * offset * -1;
    const ty = target.y + Math.cos(target.heading) * offset * -1;
    let steer = pursue(s.x, s.y, s.heading, tx, ty);
    if (this.fault === 'collision' && step?.kind === 'pull_away') steer = 0;

    // --- Speed planning -----------------------------------------------------
    const limitMph = sess.speedLimitMph;
    let mph = limitMph - 2;
    if (this.fault === 'speeding') mph = limitMph + 15;
    if (this.fault === 'too_slow') mph = Math.max(6, limitMph - 13);
    let vmax = mph * MPS;
    // Curves ahead.
    for (let d = 0; d <= 40; d += 2) {
      const p0 = poseAt(path, here + d);
      const p1 = poseAt(path, here + d + 2);
      let dh = p1.heading - p0.heading;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      const kappa = Math.abs(dh) / 2;
      if (kappa > 1e-3) {
        const vc = Math.sqrt(1.7 / kappa);
        vmax = Math.min(vmax, Math.sqrt(vc * vc + 2 * 2.0 * d));
      }
    }
    const reasons: string[] = [];
    // Plan against where the car will be when this command ends.
    const ahead = here + v * this.cadence;
    const stopAt = (sStop: number, why: string) => {
      const allowed = stopSpeed(sStop - ahead - 0.6);
      this.debug?.(`stopAt ${sStop.toFixed(1)} here ${here.toFixed(1)} allowed ${allowed.toFixed(2)} vmax ${vmax.toFixed(2)} ${why}`);
      if (allowed < vmax) {
        vmax = allowed;
        reasons.push(why);
      }
    };

    // Pull away only when the lane behind is clear and the signal has been on a moment.
    if (step?.kind === 'pull_away' && this.fault !== 'collision') {
      if (this.pullAwayReadyAt < 0) this.pullAwayReadyAt = w.t + 2.0;
      const lane = step.lane;
      const busy = w.traffic.some((a) => {
        const p = project(lane.path, a.x, a.y);
        const me = project(lane.path, ego.cx, ego.cy).s;
        return p.dist < 2.5 && p.s < me + 8 && p.s > me - 45 && a.v > 0.5;
      });
      if (w.t < this.pullAwayReadyAt || busy) {
        return [...calls, { name: 'stop_now', args: { reason: busy ? 'Waiting for traffic to pass before pulling out.' : 'Signal on, mirror checked, waiting a moment.' } }];
      }
    }

    // The next intersection on the route.
    const next = steps.find((x): x is Extract<Step, { kind: 'intersection' }> => x.kind === 'intersection');
    this.debug?.(`next ${next?.intersection.id} cleared ${[...this.cleared].join(',')} step ${step?.kind}`);
    if (next) {
      const I = next.intersection;
      const arm = next.lane.approach!.arm;
      const lineS = next.approachS - FRONT;
      const key = `${I.id}:${next.move}`;
      const distToLine = lineS - here;
      const stopped = v < 0.05 && distToLine < 1.2;
      if (stopped && !this.stillAt.has(key)) this.stillAt.set(key, w.t);
      if (!stopped && this.stillAt.has(key) && distToLine > 1.2) this.stillAt.delete(key);
      const waited = this.stillAt.has(key) ? w.t - this.stillAt.get(key)! : 0;
      if (I.control === 'signal' && this.fault !== 'red_light') {
        const color = signalState(city, I, arm, w.t, w.signalShift);
        const canStop = distToLine > (v * v) / (2 * 3.2) + 0.5;
        if (color === 'red' || (color === 'yellow' && canStop)) {
          stopAt(lineS, `Light is ${color}; stopping at the line.`);
          this.cleared.delete(key);
        }
      } else if (I.stopArms.includes(arm) && !this.cleared.has(key) && this.fault !== 'stop_sign') {
        stopAt(lineS, 'Stop sign ahead; coming to a full stop at the line.');
        if (waited > 1.2 && this.clearToGo(next)) this.cleared.add(key);
      } else if (I.stopArms.includes(arm) && this.fault !== 'stop_sign' && distToLine > -1 && distToLine < 3 && v < 1.5 && !this.clearToGo(next)) {
        // Cleared once, but something has come along since (say, while waiting for a pedestrian).
        stopAt(lineS, 'Waiting for a gap in cross traffic.');
      }
      // Yield on left turns, and wait for a gap at a minor stop.
      if (next.movement === 'left' && distToLine < 25 && distToLine > -0.5 && !this.oncomingClear(next)) stopAt(lineS, 'Yielding to oncoming traffic before turning left.');
    }

    // Pedestrians in a crosswalk on the path ahead.
    if (this.fault !== 'pedestrian') {
      for (const p of w.pedestrians) {
        if (!p.inRoad && !(p.mode === 'crossing' && p.state === 'crossing')) continue;
        if (!p.inRoad && p.s > p.roadSpan[1]) continue;
        const cw = city.crosswalks.find((c) => dist(c.a[0], c.a[1], p.x, p.y) < 30 && p.x >= c.rect.x0 - 2.5 && p.x <= c.rect.x1 + 2.5 && p.y >= c.rect.y0 - 2.5 && p.y <= c.rect.y1 + 2.5);
        if (!cw) continue;
        const cx = (cw.rect.x0 + cw.rect.x1) / 2;
        const cy = (cw.rect.y0 + cw.rect.y1) / 2;
        const pr = project(path, cx, cy, here - 5, here + 60);
        if (pr.dist > 8 || pr.s < here - 2) continue;
        stopAt(pr.s - 1.5 - FRONT - 0.8, 'Pedestrian in the crosswalk; waiting for them to cross.');
      }
    }

    // Cars ahead on the path.
    for (const a of w.traffic) {
      const pr = project(path, a.x, a.y, here, here + 50);
      if (pr.dist > 2.4 || pr.s <= here) continue;
      const gap = pr.s - ahead - FRONT - a.length / 2;
      const follow = Math.max(0, gap - 4) ;
      const allowed = stopSpeed(follow, 2.4) + a.v * 0.6;
      if (allowed < vmax) {
        vmax = allowed;
        reasons.push('Keeping a safe gap to the car ahead.');
      }
    }

    // Pull over: stop at the marked point.
    const po = steps.find((x): x is Extract<Step, { kind: 'pull_over' }> => x.kind === 'pull_over');
    if (po && steps[0] === po) stopAt(po.stopS, 'Pulling over to the curb and stopping.');
    // Before a lane change, let anyone in the target lane go by.
    const lc = steps[0]?.kind === 'lane_change' ? steps[0] : undefined;
    if (lc && here > lc.ramp0 - 25 && here < lc.ramp1) {
      for (const a of w.traffic) {
        const pr = project(lc.to.path, a.x, a.y);
        const me = project(lc.to.path, ego.cx, ego.cy).s;
        if (pr.dist < 2 && Math.abs(pr.s - me) < 14) {
          vmax = Math.min(vmax, Math.max(0, v - 1.5));
          reasons.push('Letting the car in the next lane pass first.');
        }
      }
    }

    // The car's speed control eases into a target, so ask for a little less while slowing.
    const command = vmax < v - 0.2 ? Math.max(0, vmax - 1.5) : vmax;
    const outMph = command / MPS;
    if (outMph < 0.2 && v < 0.3) return [...calls, { name: 'stop_now', args: { reason: reasons[0] ?? 'Holding.' } }];
    return [...calls, this.motion(steer, Math.min(outMph, sess.speedCeilingMph), reasons[0] ?? describe(step, mph))];
  }

  private clearToGo(next: Extract<Step, { kind: 'intersection' }>): boolean {
    const w = this.session.world;
    const I = next.intersection;
    const b = I.box;
    for (const a of w.traffic) {
      if (a.x > b.x0 - 1 && a.x < b.x1 + 1 && a.y > b.y0 - 1 && a.y < b.y1 + 1) return false;
      if (a.edge.kind === 'connector' && a.edge.intersection === I) return false;
    }
    if (I.control === 'all-way-stop') {
      const mine = w.egoStopArrival.get(I.id) ?? Infinity;
      for (const a of w.traffic) {
        const arr = a.stopArrival;
        if (arr !== null && a.edge.approach?.intersection === I && arr < mine) return false;
      }
      return true;
    }
    // Minor stop: no through traffic close.
    for (const a of w.traffic) {
      const e: Edge = a.edge;
      if (e.kind === 'lane' && e.approach?.intersection === I && !I.stopArms.includes(e.approach.arm)) {
        const d = e.path.length - a.s;
        if (d / Math.max(a.v, 0.5) < 6.5 && d < 80) return false;
      }
    }
    return true;
  }

  private oncomingClear(next: Extract<Step, { kind: 'intersection' }>): boolean {
    const w = this.session.world;
    const I = next.intersection;
    const opp: Dir = OPPOSITE[next.lane.approach!.arm];
    for (const a of w.traffic) {
      const e = a.edge;
      if (e.kind === 'connector' && e.intersection === I && e.from && w.city!.edges.get(e.from)?.approach?.arm === opp) return false;
      if (e.kind === 'lane' && e.approach?.intersection === I && e.approach.arm === opp) {
        const d = e.path.length - a.s;
        if (d / Math.max(a.v, 0.5) < 7 && d < 90) {
          if (I.control === 'signal' && signalState(w.city!, I, opp, w.t, w.signalShift) === 'red' && a.v < 0.5) continue;
          return false;
        }
      }
    }
    return true;
  }
}

function describe(step: Step | undefined, mph: number): string {
  if (!step) return 'Driving on.';
  switch (step.kind) {
    case 'pull_away':
      return 'Signal on and the lane is clear; pulling away from the curb.';
    case 'lane_change':
      return `Signalling and moving into the ${step.side} lane.`;
    case 'intersection':
      return step.movement === 'straight' ? `Continuing straight at about ${Math.round(mph)} mph.` : `Setting up to turn ${step.movement}.`;
    case 'pull_over':
      return 'Heading for the curb to pull over.';
    default:
      return 'Driving on.';
  }
}

export interface ScriptedOutcome {
  calls: number;
}

/** Drive a whole attempt in paused mode. */
export async function driveScripted(session: BenchSession, fault: Fault = 'none', maxCalls = 20000): Promise<ScriptedOutcome> {
  const driver = new ReferenceDriver(session, fault);
  let calls = 0;
  while (!session.ended && calls < maxCalls) {
    for (const c of driver.decide()) {
      await session.callTool(c.name, c.args);
      calls++;
      if (session.ended) break;
    }
  }
  return { calls };
}

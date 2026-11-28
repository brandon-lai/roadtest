/**
 * Scripted traffic. Each car follows lane and turn edges, keeps its distance
 * with the Intelligent Driver Model, stops for red lights and stop signs, takes
 * turns at all-way stops, waits for gaps at minor stops and treats the test car
 * and pedestrians in its path as obstacles. All choices come from the run's
 * seeded generator, so every model meets the same traffic.
 */
import traffic from '@roadtest/config/traffic.json';
import { type BodyRef, dcos, dsin, DT, type Rng, type StateHasher, toMps, wrapAngle } from '@roadtest/sim';
import { type City, type Dir, type Edge, type Intersection, OPPOSITE, signalState, VEC } from './city';
import { poseAt, project } from './geom';
import type { BenchWorld } from './world';

const IDM = traffic.idm;
const SQRT_AB = Math.sqrt(IDM.accel * IDM.comfortDecel);
const TURN_CAP = { right: toMps(traffic.turnSpeedMph.right), left: toMps(traffic.turnSpeedMph.left) };

interface StopState {
  edgeId: string;
  waited: number;
  arrival: number;
  cleared: boolean;
  committed: boolean;
}

export class TrafficAgent {
  body?: BodyRef;
  x = 0;
  y = 0;
  heading = 0;
  s: number;
  v: number;
  /** Last applied acceleration, so the examiner can see who had to brake hard. */
  accel = 0;
  /** What the car was braking for on the last step: 'ego', another car's id, a pedestrian, or null. */
  leaderId: string | null = null;
  readonly edges: Edge[];
  private stop: StopState | null = null;
  private readonly pose = { x: 0, y: 0, heading: 0 };

  constructor(
    readonly id: string,
    readonly kind: string,
    readonly length: number,
    readonly width: number,
    readonly height: number,
    readonly color: string,
    readonly desiredFactor: number,
    private readonly city: City,
    private readonly rng: Rng,
    start: Edge,
    s: number,
    v: number,
  ) {
    this.edges = [start];
    this.s = s;
    this.v = v;
    this.extendPlan();
    this.updatePose();
  }

  /** Keep at least three edges planned ahead. Turn choices draw from the traffic stream. */
  private extendPlan(): void {
    const weights = traffic.movementWeights;
    while (this.edges.length < 4) {
      const last = this.edges[this.edges.length - 1]!;
      if (last.next.length === 0) break;
      if (last.kind === 'connector') {
        this.edges.push(this.city.edges.get(last.next[0]!)!);
        continue;
      }
      const options = last.next.map((id) => this.city.edges.get(id)!);
      const w = options.map((o) => weights[o.movement!]);
      this.edges.push(this.rng.weighted(options, w));
    }
  }

  private updatePose(): void {
    poseAt(this.edges[0]!.path, this.s, this.pose);
    this.x = this.pose.x;
    this.y = this.pose.y;
    this.heading = this.pose.heading;
  }

  get edge(): Edge {
    return this.edges[0]!;
  }

  /** When this car came to rest at its stop line, if it is waiting at one. */
  get stopArrival(): number | null {
    return this.stop && this.stop.arrival >= 0 && !this.stop.cleared ? this.stop.arrival : null;
  }

  /** Distance along the plan to the nearest obstacle ahead, and its speed along the path. */
  private leader(world: BenchWorld): { gap: number; speed: number; id: string } | null {
    const look = traffic.lookahead;
    let best: { gap: number; speed: number; id: string } | null = null;
    const consider = (id: string, ox: number, oy: number, oh: number, ov: number, olen: number, owid: number, isPed: boolean) => {
      const dx = ox - this.x;
      const dy = oy - this.y;
      if (dx * dx + dy * dy > (look + 6) * (look + 6)) return;
      const thr = this.width / 2 + (isPed ? 0.9 : owid / 2 + traffic.lateralMargin);
      let offset = -this.s;
      for (let k = 0; k < this.edges.length && offset < look; k++) {
        const e = this.edges[k]!;
        const from = k === 0 ? this.s + 0.05 : 0;
        const p = project(e.path, ox, oy, from, e.path.length);
        const inside = p.s > from && p.s < e.path.length - 1e-6;
        if (inside && p.dist < thr) {
          const along = offset + p.s;
          const gap = along - this.length / 2 - (isPed ? 0.4 : olen / 2);
          const pathHeading = poseAt(e.path, p.s).heading;
          const speed = isPed ? 0 : Math.max(0, ov * dcos(wrapAngle(oh - pathHeading)));
          if (!best || gap < best.gap) best = { gap, speed, id };
          return;
        }
        offset += e.path.length;
      }
    };
    const ego = world.ego;
    consider('ego', ego.cx, ego.cy, ego.state.heading, ego.state.speed, ego.spec.length, ego.spec.width, false);
    for (const a of world.traffic) {
      if (a !== this) consider(a.id, a.x, a.y, a.heading, a.v, a.length, a.width, false);
    }
    for (const p of world.pedestrians) {
      if (p.inRoad) consider(p.id, p.x, p.y, 0, 0, 0, 0, true);
    }
    return best;
  }

  private boxOccupied(world: BenchWorld, I: Intersection): boolean {
    const b = I.box;
    const inBox = (x: number, y: number) => x > b.x0 - 0.5 && x < b.x1 + 0.5 && y > b.y0 - 0.5 && y < b.y1 + 0.5;
    if (inBox(world.ego.cx, world.ego.cy)) return true;
    for (const a of world.traffic) {
      if (a === this) continue;
      if (inBox(a.x, a.y) || (a.edge.kind === 'connector' && a.edge.intersection === I)) return true;
    }
    return false;
  }

  private mayProceed(world: BenchWorld, I: Intersection, stop: StopState): boolean {
    if (this.boxOccupied(world, I)) return false;
    if (I.control === 'all-way-stop') {
      const egoArrival = world.egoStopArrival.get(I.id);
      if (egoArrival !== undefined && egoArrival <= stop.arrival) return false;
      for (const a of world.traffic) {
        if (a === this || !a.stop || a.stop.waited <= 0) continue;
        const e = a.edge;
        if (e.approach?.intersection !== I) continue;
        if (a.stop.arrival < stop.arrival || (a.stop.arrival === stop.arrival && a.id < this.id)) return false;
      }
      return true;
    }
    // Minor stop: wait for a gap in traffic on the through street.
    const gapT = traffic.minorGapSeconds;
    const closing = (dist: number, v: number) => dist / Math.max(v, 0.5) < gapT && dist < 70;
    for (const a of world.traffic) {
      if (a === this) continue;
      const e = a.edge;
      if (e.kind === 'lane' && e.approach?.intersection === I && !I.stopArms.includes(e.approach.arm)) {
        if (closing(e.path.length - a.s, a.v)) return false;
      }
    }
    const lane = world.city ? egoApproach(world, I) : null;
    if (lane !== null && closing(lane, Math.abs(world.ego.state.speed))) return false;
    return true;
  }

  computeAccel(world: BenchWorld): number {
    const e = this.edge;
    const v0 = Math.max(0.5, e.speedLimit * this.desiredFactor);
    const ratio = this.v / v0;
    const r2 = ratio * ratio;
    let acc = IDM.accel * (1 - r2 * r2);

    const applyGap = (gap: number, speed: number) => {
      if (gap <= 0.05) {
        acc = Math.min(acc, -IDM.maxDecel);
        return;
      }
      const sStar = IDM.minGap + Math.max(0, this.v * IDM.headway + (this.v * (this.v - speed)) / (2 * SQRT_AB));
      const q = sStar / gap;
      acc = Math.min(acc, IDM.accel * (1 - r2 * r2) - IDM.accel * q * q);
    };

    const lead = this.leader(world);
    this.leaderId = lead?.id ?? null;
    if (lead) applyGap(lead.gap, lead.speed);

    // Stop lines.
    if (e.kind === 'lane' && e.approach && e.approach.intersection.control !== 'none') {
      const I = e.approach.intersection;
      const arm = e.approach.arm;
      if (!this.stop || this.stop.edgeId !== e.id) {
        this.stop = { edgeId: e.id, waited: 0, arrival: -1, cleared: false, committed: false };
      }
      const st = this.stop;
      const toLine = e.path.length - this.s - this.length / 2;
      if (I.control === 'signal') {
        const color = signalState(this.city, I, arm, world.t, world.signalShift);
        let mustStop = false;
        if (color === 'red') mustStop = !st.committed;
        else if (color === 'yellow') {
          if (!st.committed) {
            if (toLine > (this.v * this.v) / (2 * traffic.yellowStopDecel) + 1) mustStop = true;
            else st.committed = true;
          }
        } else st.committed = toLine < 2;
        if (mustStop) applyGap(toLine + IDM.minGap, 0);
      } else if (I.stopArms.includes(arm) && !st.cleared) {
        if (toLine < 1.5 && this.v < 0.15) {
          if (st.arrival < 0) st.arrival = world.t;
          st.waited += DT;
          if (st.waited >= traffic.stopSignWait && this.mayProceed(world, I, st)) st.cleared = true;
        }
        if (!st.cleared) applyGap(toLine + IDM.minGap, 0);
      }
    }

    // Left turns yield to oncoming traffic, the test car included.
    const turn = this.edges[1];
    if (e.kind === 'lane' && turn?.kind === 'connector' && turn.movement === 'left' && e.approach) {
      const toEnd = e.path.length - this.s - this.length / 2;
      if (toEnd < 10 && !this.oncomingClear(world, e.approach.intersection, e.approach.arm)) applyGap(toEnd + IDM.minGap, 0);
    }

    // Slow down for turns ahead.
    const cap = (edge: Edge | undefined) => (edge?.kind === 'connector' && edge.movement !== 'straight' ? TURN_CAP[edge.movement!] : Infinity);
    const here = cap(e);
    if (this.v > here) acc = Math.min(acc, -IDM.comfortDecel);
    const nextCap = cap(this.edges[1]);
    if (nextCap < Infinity && this.v > nextCap) {
      const d = Math.max(1, e.path.length - this.s);
      acc = Math.min(acc, -(this.v * this.v - nextCap * nextCap) / (2 * d));
    }
    return Math.max(-IDM.maxDecel, Math.min(IDM.accel, acc));
  }

  private oncomingClear(world: BenchWorld, I: Intersection, arm: Dir): boolean {
    const opp = OPPOSITE[arm];
    for (const a of world.traffic) {
      if (a === this) continue;
      const e = a.edge;
      if (e.kind === 'connector' && e.intersection === I && e.movement !== 'left') {
        const from = this.city.edges.get(e.from!);
        if (from?.approach?.arm === opp) return false;
      }
      if (e.kind === 'lane' && e.approach?.intersection === I && e.approach.arm === opp) {
        const next = a.edges[1];
        if (next?.movement === 'left' || a.v < 0.5) continue;
        const d = e.path.length - a.s;
        if (d / a.v < 5.5 && d < 80) return false;
      }
    }
    // The test car coming the other way.
    const ego = world.ego;
    const box = I.box;
    if (ego.cx > box.x0 && ego.cx < box.x1 && ego.cy > box.y0 && ego.cy < box.y1 && Math.abs(ego.state.speed) > 0.5) return false;
    const v = Math.abs(ego.state.speed);
    if (v > 0.5) {
      const st = opp === 'E' || opp === 'W' ? I.ew : I.ns;
      const dir = VEC[OPPOSITE[opp]];
      const lateral = opp === 'E' || opp === 'W' ? Math.abs(ego.cy - st.at) : Math.abs(ego.cx - st.at);
      const toward = dcos(ego.state.heading) * dir[0] + dsin(ego.state.heading) * dir[1];
      const d = opp === 'E' ? ego.cx - box.x1 : opp === 'W' ? box.x0 - ego.cx : opp === 'N' ? ego.cy - box.y1 : box.y0 - ego.cy;
      if (lateral < st.halfWidth && toward > 0.7 && d > -1 && d / v < 5.5 && d < 80) return false;
    }
    return true;
  }

  integrate(_world: BenchWorld, acc: number): void {
    this.accel = acc;
    this.v = Math.max(0, this.v + acc * DT);
    this.s += this.v * DT;
    while (this.s > this.edge.path.length && this.edges.length > 1) {
      this.s -= this.edge.path.length;
      this.edges.shift();
      this.stop = null;
      this.extendPlan();
    }
    if (this.s > this.edge.path.length) this.s = this.edge.path.length;
    this.updatePose();
  }

  hashInto(h: StateHasher): void {
    h.str(this.edge.id).f64(this.s).f64(this.v).f64(this.x).f64(this.y);
  }
}

/**
 * Distance from the test car's front to the box of `I`, if it is driving on a
 * lane toward it on a through arm. Used by cars waiting at minor stops.
 */
function egoApproach(world: BenchWorld, I: Intersection): number | null {
  const ego = world.ego;
  const box = I.box;
  const x = ego.cx;
  const y = ego.cy;
  const c = dcos(ego.state.heading);
  const s = dsin(ego.state.heading);
  const along = (dx: number, dy: number) => dx * c + dy * s;
  // Only a car on the through street heading toward the box matters.
  for (const arm of I.arms) {
    if (I.stopArms.includes(arm)) continue;
    const onEw = arm === 'E' || arm === 'W';
    const st = onEw ? I.ew : I.ns;
    const lateral = onEw ? Math.abs(y - st.at) : Math.abs(x - st.at);
    if (lateral > st.halfWidth) continue;
    const dist = arm === 'E' ? x - box.x1 : arm === 'W' ? box.x0 - x : arm === 'N' ? y - box.y1 : box.y0 - y;
    if (dist < 0 || dist > 80) continue;
    const toward = arm === 'E' ? along(-1, 0) : arm === 'W' ? along(1, 0) : arm === 'N' ? along(0, -1) : along(0, 1);
    if (toward > 0.3) return Math.max(0, dist - ego.spec.length / 2);
  }
  return null;
}

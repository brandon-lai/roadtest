/**
 * License test routes: from a few lines of config to the lanes, turn paths,
 * reference path and examiner steps a test follows, plus the variant's traffic,
 * pedestrians and parked cars.
 */
import examinerConfig from '@roadtest/config/examiner.json';
import routesConfig from '@roadtest/config/routes/license-test.json';
import traffic from '@roadtest/config/traffic.json';
import vehicles from '@roadtest/config/vehicles.json';
import { dcos, dsin, PI, type Rng } from '@roadtest/sim';
import { centreOffset, type CarSpec } from '@roadtest/vehicles';
import {
  type City,
  type Dir,
  type Edge,
  headingOf,
  type Intersection,
  type Movement,
  OPPOSITE,
  RIGHT_OF,
  startPoint,
  VEC,
} from './city';
import { arcPoints, dist, polyline, type Polyline, type Pt } from './geom';
import { PedestrianAgent } from './pedestrians';
import { TrafficAgent } from './traffic';
import type { BenchWorld } from './world';

export interface RouteConfig {
  id: string;
  seed: number;
  start: { street: string; dir: string; at: number };
  moves: string[];
  pullOverAt: number;
  pedestrian?: { move: number; crosswalk: string };
  oncoming?: { move: number };
}

export const LICENSE_VARIANTS: RouteConfig[] = routesConfig.variants;

export type Step =
  | { kind: 'pull_away'; lane: Edge; shoulder: Edge; s0: number; s1: number }
  | {
      kind: 'intersection';
      move: number;
      intersection: Intersection;
      movement: Movement;
      /** A bend at a corner: no choice to make, no signal needed. */
      bend: boolean;
      lane: Edge;
      connector: Edge;
      exit: Edge;
      approachS: number;
      exitS: number;
    }
  | { kind: 'lane_change'; lane: Edge; to: Edge; side: 'left' | 'right'; zone0: number; zone1: number; ramp0: number; ramp1: number }
  | { kind: 'pull_over'; lane: Edge; shoulder: Edge; ramp0: number; stopS: number }
  | { kind: 'back_up' }
  | { kind: 'end' };

export interface PathPiece {
  edge: Edge;
  /** Route arc length where the piece starts and ends. */
  s0: number;
  s1: number;
}

export interface PlannedRoute {
  id: string;
  path: Polyline;
  pieces: PathPiece[];
  steps: Step[];
  finalShoulder: Edge;
  stopPoint: { x: number; y: number; heading: number };
}

function smoothstep(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function laneAlong(lane: Edge, x: number, y: number): number {
  const d = VEC[lane.dir!];
  const p = startPoint(lane.path);
  return (x - p[0]) * d[0] + (y - p[1]) * d[1];
}

function lanePoint(lane: Edge, s: number, lateral: number): Pt {
  const d = VEC[lane.dir!];
  const r = VEC[RIGHT_OF[lane.dir!]];
  const p = startPoint(lane.path);
  return [p[0] + d[0] * s + r[0] * lateral, p[1] + d[1] * s + r[1] * lateral];
}

function sibling(city: City, lane: Edge, index: number): Edge | undefined {
  return city.edges.get(`${lane.street!.id}.${lane.dir}${index}#${lane.segment!.split('#')[1]}`);
}

function shoulderOf(city: City, lane: Edge): Edge | undefined {
  return city.edges.get(`${lane.street!.id}.${lane.dir}P#${lane.segment!.split('#')[1]}`);
}

/** Where a route begins: parked at a curb (the test start), or already in a lane (after a missed direction). */
export type RouteStart = { kind: 'curb'; street: string; dir: string; at: number } | { kind: 'lane'; lane: Edge; s: number };

/** A lane-level plan: the lanes and turns, with lane changes wherever a turn needs one. */
interface LanePlan {
  first: Edge;
  firstS: number;
  shoulder?: Edge;
  legs: Array<{ lane: Edge; fromS: number; change?: Edge; connector?: Edge; move?: number }>;
}

function planLanes(city: City, id: string, start: RouteStart, moves: readonly string[], moveOffset = 0): LanePlan {
  let first: Edge;
  let firstS: number;
  let shoulder: Edge | undefined;
  if (start.kind === 'curb') {
    const st = city.streets.get(start.street);
    if (!st) throw new Error(`${id}: unknown street ${start.street}`);
    const dir = start.dir as Dir;
    const startPt: Pt = st.axis === 'x' ? [start.at, st.at] : [st.at, start.at];
    shoulder = city.shoulders.find((e) => {
      if (e.street !== st || e.dir !== dir) return false;
      const s = laneAlong(e, startPt[0], startPt[1]);
      return s > 6 && s < e.path.length - 18;
    });
    if (!shoulder) throw new Error(`${id}: no parking shoulder at ${start.street} ${start.at}`);
    first = sibling(city, shoulder, st.section.lanes - 1)!;
    firstS = laneAlong(first, startPt[0], startPt[1]);
  } else {
    first = start.lane;
    firstS = start.s;
  }
  const legs: LanePlan['legs'] = [];
  let lane = first;
  let fromS = firstS;
  moves.forEach((m, i) => {
    const movement = m as Movement;
    const pick = (l: Edge) => l.next.map((e) => city.edges.get(e)!).find((c) => c.movement === movement);
    let connector = pick(lane);
    let change: Edge | undefined;
    if (!connector) {
      for (let k = 0; k < lane.laneCount!; k++) {
        const other = sibling(city, lane, k);
        if (other && other !== lane && pick(other)) {
          change = other;
          connector = pick(other);
          break;
        }
      }
    }
    if (!connector) throw new Error(`${id}: move ${i} (${m}) is not possible at ${lane.approach!.intersection.id}`);
    legs.push({ lane, fromS, change, connector, move: i + moveOffset });
    lane = city.edges.get(connector.to!)!;
    fromS = 0;
  });
  legs.push({ lane, fromS });
  return { first, firstS, shoulder, legs };
}

/** Moves from a lane to a target lane: shortest drive on the lane graph, lane changes allowed. */
export function findMoves(city: City, from: Edge, target: Edge): string[] | null {
  const dist = new Map<string, number>([[from.id, 0]]);
  const prev = new Map<string, { id: string; move?: string }>();
  const open: string[] = [from.id];
  const done = new Set<string>();
  while (open.length) {
    open.sort((a, b) => dist.get(a)! - dist.get(b)! || (a < b ? -1 : 1));
    const id = open.shift()!;
    if (done.has(id)) continue;
    done.add(id);
    if (id === target.id) break;
    const lane = city.edges.get(id)!;
    const d0 = dist.get(id)!;
    const relax = (to: string, cost: number, move?: string) => {
      const nd = d0 + cost;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd);
        prev.set(to, { id, move });
        open.push(to);
      }
    };
    for (const cid of lane.next) {
      const c = city.edges.get(cid)!;
      relax(c.to!, lane.path.length + c.path.length + (c.movement === 'straight' ? 0 : 12), c.movement);
    }
    for (let k = 0; k < (lane.laneCount ?? 1); k++) {
      const sib = sibling(city, lane, k);
      if (sib && sib !== lane) relax(sib.id, 18);
    }
  }
  if (!prev.has(target.id) && from.id !== target.id) return null;
  const moves: string[] = [];
  let cur = target.id;
  while (cur !== from.id) {
    const p = prev.get(cur)!;
    if (p.move) moves.unshift(p.move);
    cur = p.id;
  }
  return moves;
}

export function planRoute(city: City, cfg: RouteConfig): PlannedRoute {
  return buildRoute(city, cfg.id, { kind: 'curb', ...cfg.start }, cfg.moves, cfg.pullOverAt);
}

export function buildRoute(city: City, id: string, start: RouteStart, moves: readonly string[], pullOverAt: number, moveOffset = 0): PlannedRoute {
  const g = examinerConfig;
  const plan = planLanes(city, id, start, moves, moveOffset);
  const fromCurb = start.kind === 'curb';
  const pts: Pt[] = [];
  const pieceEdges: Array<{ edge: Edge; startIndex: number }> = [];
  const marks: Record<string, number> = {};
  const add = (p: Pt) => {
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) pts.push(p);
  };
  const mark = (name: string) => {
    marks[name] = pts.length - 1;
  };

  const shoulderOffset = (lane: Edge) => lane.halfWidth + lane.street!.section.shoulder / 2;
  const finalLeg = plan.legs[plan.legs.length - 1]!;
  const finalLane = finalLeg.lane;
  if (finalLane.laneCount !== 1) throw new Error(`${id}: pull over must be on a single-lane street`);
  const finalShoulder = shoulderOf(city, finalLane);
  if (!finalShoulder) throw new Error(`${id}: no shoulder to pull over into`);
  const st = finalLane.street!;
  const stopAlong =
    st.axis === 'x'
      ? laneAlong(finalLane, pullOverAt, startPoint(finalLane.path)[1])
      : laneAlong(finalLane, startPoint(finalLane.path)[0], pullOverAt);

  plan.legs.forEach((leg, li) => {
    const lane = leg.lane;
    const isFirst = li === 0;
    const pullAway = isFirst && fromCurb;
    const isLast = li === plan.legs.length - 1;
    pieceEdges.push({ edge: lane, startIndex: Math.max(0, pts.length - 1) });
    const L = lane.path.length;
    const end = isLast ? Math.min(stopAlong + 25, L - 2) : L;
    // Lateral profile along this lane: pull-away ramp, lane change ramp, pull-over ramp.
    const ramps: Array<{ s0: number; s1: number; from: number; to: number }> = [];
    if (pullAway) ramps.push({ s0: leg.fromS + 1, s1: leg.fromS + 1 + g.pullAwayRampM, from: shoulderOffset(lane), to: 0 });
    let changeRamp: { s0: number; s1: number } | undefined;
    if (leg.change) {
      const a = (pullAway ? leg.fromS + 1 + g.pullAwayRampM : leg.fromS) + 8;
      const b = L - 25;
      const r0 = b - a >= g.laneChangeRampM ? a + (b - a - g.laneChangeRampM) / 2 : a;
      changeRamp = { s0: r0, s1: r0 + g.laneChangeRampM };
      const side = (leg.change.laneIndex! > lane.laneIndex! ? 1 : -1) * lane.street!.section.laneWidth;
      ramps.push({ s0: r0, s1: r0 + g.laneChangeRampM, from: 0, to: side });
    }
    if (isLast) ramps.push({ s0: stopAlong - 4 - g.pullOverRampM, s1: stopAlong - 4, from: 0, to: shoulderOffset(lane) });
    const base = pullAway ? shoulderOffset(lane) : 0;
    const lateralAt = (s: number) => {
      let v = base;
      for (const r of ramps) {
        if (s >= r.s1) v += r.to - r.from;
        else if (s > r.s0) v += (r.to - r.from) * smoothstep((s - r.s0) / (r.s1 - r.s0));
      }
      return v;
    };
    for (let s = leg.fromS; s < end; s += 1) {
      add(lanePoint(lane, s, lateralAt(s)));
      if (isFirst && Math.abs(s - leg.fromS) < 0.5) mark('start');
      if (isFirst && s >= leg.fromS + 1 + (pullAway ? g.pullAwayRampM : 0) && marks['pullAwayEnd'] === undefined) mark('pullAwayEnd');
      if (changeRamp && s >= changeRamp.s0 && marks[`lc0-${li}`] === undefined) mark(`lc0-${li}`);
      if (changeRamp && s >= changeRamp.s1 && marks[`lc1-${li}`] === undefined) mark(`lc1-${li}`);
      if (isLast && s >= stopAlong - 4 - g.pullOverRampM && marks['po0'] === undefined) mark('po0');
      if (isLast && s >= stopAlong && marks['stop'] === undefined) mark('stop');
    }
    add(lanePoint(lane, end, lateralAt(end)));
    if (leg.change) {
      mark(`lcEnd-${li}`);
      pieceEdges.push({ edge: leg.change, startIndex: marks[`lc1-${li}`] ?? pts.length - 1 });
    }
    if (isLast && marks['stop'] === undefined) mark('stop');
    if (leg.connector) {
      mark(`approach-${li}`);
      pieceEdges.push({ edge: leg.connector, startIndex: pts.length - 1 });
      const c = leg.connector.path;
      for (let i = 1; i < c.count; i++) add([c.xy[i * 2]!, c.xy[i * 2 + 1]!]);
      mark(`exit-${li}`);
    }
  });

  const path = polyline(pts);
  const sAt = (name: string) => path.cum[marks[name]!]!;
  const pieces: PathPiece[] = pieceEdges.map((p, i) => ({
    edge: p.edge,
    s0: path.cum[Math.min(p.startIndex, path.count - 1)]!,
    s1: i + 1 < pieceEdges.length ? path.cum[Math.min(pieceEdges[i + 1]!.startIndex, path.count - 1)]! : path.length,
  }));

  const out: Step[] = [];
  if (fromCurb) out.push({ kind: 'pull_away', lane: plan.first, shoulder: plan.shoulder!, s0: sAt('start'), s1: sAt('pullAwayEnd') });
  plan.legs.forEach((leg, li) => {
    if (leg.change) {
      const zoneStart = li === 0 ? sAt('pullAwayEnd') : sAt(`exit-${li - 1}`);
      out.push({
        kind: 'lane_change',
        lane: leg.lane,
        to: leg.change,
        side: leg.change.laneIndex! > leg.lane.laneIndex! ? 'right' : 'left',
        zone0: zoneStart,
        zone1: sAt(`approach-${li}`) - 5,
        ramp0: sAt(`lc0-${li}`),
        ramp1: sAt(`lc1-${li}`),
      });
    }
    if (leg.connector) {
      const I = leg.connector.intersection!;
      out.push({
        kind: 'intersection',
        move: leg.move!,
        intersection: I,
        movement: leg.connector.movement!,
        bend: I.kind === 'corner',
        lane: leg.change ?? leg.lane,
        connector: leg.connector,
        exit: city.edges.get(leg.connector.to!)!,
        approachS: sAt(`approach-${li}`),
        exitS: sAt(`exit-${li}`),
      });
    }
  });
  out.push({ kind: 'pull_over', lane: finalLane, shoulder: finalShoulder, ramp0: sAt('po0'), stopS: sAt('stop') });
  out.push({ kind: 'back_up' });
  out.push({ kind: 'end' });

  const stopPt = lanePoint(finalLane, stopAlong, shoulderOffset(finalLane));
  return {
    id,
    path,
    pieces,
    steps: out,
    finalShoulder,
    stopPoint: { x: stopPt[0], y: stopPt[1], heading: headingOf(finalLane.dir!) },
  };
}

/** Where the test car starts: parked at the curb, rear axle on the shoulder line. */
export function startPose(city: City, cfg: RouteConfig): { x: number; y: number; heading: number } {
  const plan = planLanes(city, cfg.id, { kind: 'curb', ...cfg.start }, cfg.moves);
  const lane = plan.first;
  const p = lanePoint(lane, plan.firstS, lane.halfWidth + lane.street!.section.shoulder / 2);
  return { x: p[0], y: p[1], heading: headingOf(lane.dir!) };
}

export interface Encounter {
  kind: 'pedestrian' | 'oncoming';
  /** Route arc length at which it triggers. */
  triggerS: number;
  fired: boolean;
  fire: (world: BenchWorld) => void;
}

function pickKind(rng: Rng): { kind: string; length: number; width: number; height: number } {
  const kinds = vehicles.trafficCars;
  return rng.weighted(kinds, kinds.map((k) => k.weight));
}

/** Traffic, pedestrians, parked cars and triggered encounters for one variant. */
export function populateLicenseWorld(world: BenchWorld, route: PlannedRoute, cfg: RouteConfig, egoSpec: CarSpec): Encounter[] {
  const city = world.city!;
  const rng = world.trafficRng;
  const prng = world.pedRng;
  const srng = world.sceneryRng;
  const start = startPose(city, cfg);
  const ex = examinerConfig;

  // Parked cars around the start, and along residential shoulders away from the route's maneuvers.
  const startShoulder = (route.steps[0] as Extract<Step, { kind: 'pull_away' }>).shoulder;
  const egoFront = egoSpec.length - egoSpec.rearOverhang;
  const parkAt = (edge: Edge, s: number, id: string) => {
    const k = pickKind(srng);
    const d = VEC[edge.dir!];
    const a = startPoint(edge.path);
    const x = a[0] + d[0] * s;
    const y = a[1] + d[1] * s;
    world.addParked({ id, x, y, heading: headingOf(edge.dir!), length: k.length, width: k.width, height: k.height, kind: k.kind, color: srng.pick(traffic.carColors) });
    return k.length;
  };
  const along = (edge: Edge, x: number, y: number) => {
    const d = VEC[edge.dir!];
    const a = startPoint(edge.path);
    return (x - a[0]) * d[0] + (y - a[1]) * d[1];
  };
  const egoS = along(startShoulder, start.x, start.y);
  const aheadLen = 4.5;
  parkAt(startShoulder, egoS + egoFront + ex.parkedGapAheadM + aheadLen / 2, 'parked-ahead');
  parkAt(startShoulder, egoS - egoSpec.rearOverhang - ex.parkedGapBehindM - 2.3, 'parked-behind');
  const finalShoulder = route.finalShoulder;
  const stopAlong = along(finalShoulder, route.stopPoint.x, route.stopPoint.y);
  let n = 0;
  for (const sh of city.shoulders) {
    for (let s = 4; s < sh.path.length - 4; s += 7.5) {
      if (!srng.chance(traffic.parkedCarChance)) continue;
      if (sh === startShoulder && s > egoS - 22 && s < egoS + 30) continue;
      if (sh === finalShoulder && s > stopAlong - 48 && s < stopAlong + 14) continue;
      parkAt(sh, s, `parked-${n++}`);
    }
  }

  // Ambient traffic, spread out and away from the start.
  const lanes = city.lanes;
  const placed: Array<[number, number]> = [];
  const count = (traffic as { cars?: number }).cars ?? 10;
  let guard = 0;
  while (world.traffic.length < count && guard++ < 500) {
    const lane = rng.weighted(lanes, lanes.map((l) => l.path.length));
    const s = rng.range(6, lane.path.length - 6);
    const a = startPoint(lane.path);
    const d = VEC[lane.dir!];
    const x = a[0] + d[0] * s;
    const y = a[1] + d[1] * s;
    if (dist(x, y, start.x, start.y) < traffic.spawnClearance) continue;
    if (placed.some(([px, py]) => dist(px, py, x, y) < traffic.spacing)) continue;
    placed.push([x, y]);
    const k = pickKind(rng);
    const factor = rng.range(traffic.desiredSpeedFactor[0]!, traffic.desiredSpeedFactor[1]!);
    world.addTraffic(
      new TrafficAgent(`car-${world.traffic.length}`, k.kind, k.length, k.width, k.height, rng.pick(traffic.carColors), factor, city, rng.fork(`car-${world.traffic.length}`), lane, s, lane.speedLimit * 0.7),
    );
  }

  // Ambient pedestrians on block sidewalks.
  const pedCount = (traffic as { pedestrians?: number }).pedestrians ?? 14;
  for (let i = 0; i < pedCount; i++) {
    const block = prng.pick(city.blocks);
    const side = block.sides;
    const sw = Math.min(...Object.values(side).map((s) => s!.section.sidewalk)) / 2;
    const r = block.rect;
    const rr = Math.max(1, city.config.geometry.cornerRadius - sw);
    const loopPts = roundedLoop(r.x0 + sw, r.y0 + sw, r.x1 - sw, r.y1 - sw, rr);
    const loop = polyline([...loopPts, loopPts[0]!]);
    world.addPedestrian(
      new PedestrianAgent(`ped-${i}`, prng.pick(traffic.pedestrianColors), loop, prng.range(traffic.pedestrianSpeed[0]!, traffic.pedestrianSpeed[1]!), 'loop', prng.chance(0.5) ? 1 : -1, [0, 0], prng.range(0, loop.length)),
    );
  }

  const encounters: Encounter[] = [];
  const inter = route.steps.filter((s): s is Extract<Step, { kind: 'intersection' }> => s.kind === 'intersection');
  if (cfg.pedestrian) {
    const step = inter.find((s) => s.move === cfg.pedestrian!.move);
    if (step) {
      const entry = cfg.pedestrian.crosswalk === 'entry';
      const arm: Dir = entry ? step.lane.approach!.arm : (step.exit.dir as Dir);
      const cw = city.crosswalks.find((c) => c.intersection === step.intersection && c.arm === arm);
      if (cw) {
        const travel = entry ? step.lane.dir! : step.exit.dir!;
        // Start on the curb at the test car's right, so the walker steps straight into its lane.
        const rightSide = RIGHT_OF[travel];
        const startAtA = cw.axis === 'y' ? rightSide === 'S' : rightSide === 'W';
        const from = startAtA ? cw.a : cw.b;
        const to = startAtA ? cw.b : cw.a;
        const span = dist(from[0], from[1], to[0], to[1]);
        const ux = (to[0] - from[0]) / span;
        const uy = (to[1] - from[1]) / span;
        const pathPts: Pt[] = [
          [from[0] - ux * 1.6, from[1] - uy * 1.6],
          from,
          to,
          [to[0] + ux * 2.5, to[1] + uy * 2.5],
        ];
        const pl = polyline(pathPts);
        const ped = new PedestrianAgent(`crosser-${cfg.pedestrian.move}`, prng.pick(traffic.pedestrianColors), pl, 1.3, 'crossing', 1, [1.6, 1.6 + span]);
        world.addPedestrian(ped);
        // Step out as the car arrives: late at a stop sign (the car will be waiting at the
        // line), earlier where it may roll through on green.
        const stops = step.intersection.stopArms.includes(step.lane.approach!.arm);
        const lead = stops ? ex.pedestrianTriggerStopM : ex.pedestrianTriggerM;
        encounters.push({ kind: 'pedestrian', triggerS: step.approachS - lead, fired: false, fire: () => ped.begin() });
      }
    }
  }
  if (cfg.oncoming) {
    const step = inter.find((s) => s.move === cfg.oncoming!.move);
    if (step) {
      const I = step.intersection;
      const oppArm = OPPOSITE[step.lane.approach!.arm];
      const lane = city.lanes.find((l) => l.approach?.intersection === I && l.approach.arm === oppArm && l.laneIndex === 0);
      if (lane) {
        encounters.push({
          kind: 'oncoming',
          triggerS: step.approachS - ex.oncomingTriggerM,
          fired: false,
          fire: (w) => {
            const s = Math.max(2, lane.path.length - ex.oncomingStartM);
            const a = startPoint(lane.path);
            const d = VEC[lane.dir!];
            const x = a[0] + d[0] * s;
            const y = a[1] + d[1] * s;
            if (w.traffic.some((t) => dist(t.x, t.y, x, y) < 12)) return;
            const k = pickKind(rng);
            const agent = new TrafficAgent(`oncoming-${step.move}`, k.kind, k.length, k.width, k.height, rng.pick(traffic.carColors), 0.95, city, rng.fork('oncoming'), lane, s, lane.speedLimit * 0.9);
            w.addTraffic(agent);
          },
        });
      }
    }
  }
  return encounters;
}

function roundedLoop(x0: number, y0: number, x1: number, y1: number, r: number): Pt[] {
  return [
    ...arcPoints(x1 - r, y0 + r, r, -PI / 2, 0, 1.2),
    ...arcPoints(x1 - r, y1 - r, r, 0, PI / 2, 1.2),
    ...arcPoints(x0 + r, y1 - r, r, PI / 2, PI, 1.2),
    ...arcPoints(x0 + r, y0 + r, r, PI, (3 * PI) / 2, 1.2),
  ];
}

export function rearAxleToCentre(spec: CarSpec, x: number, y: number, h: number): Pt {
  const c = centreOffset(spec);
  return [x + dcos(h) * c, y + dsin(h) * c];
}


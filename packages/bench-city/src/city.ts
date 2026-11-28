/**
 * The city as data: streets, intersections, lane and turn edges, stop lines,
 * crosswalks, curbs and signals, all derived from a config file so routes and
 * towns can be added without code changes.
 *
 * Coordinates are metres, x east, y north. Traffic keeps right.
 */
import { datan2, dcos, dsin, PI, toMps } from '@roadtest/sim';
import { arcPoints, inRect, polyline, roundedRect, type Polyline, type Pt, type Rect } from './geom';

export type Dir = 'N' | 'S' | 'E' | 'W';
export type Movement = 'straight' | 'left' | 'right';
export type Control = 'signal' | 'all-way-stop' | 'stop-minor' | 'none';

export const DIRS: readonly Dir[] = ['N', 'E', 'S', 'W'];
export const VEC: Record<Dir, Pt> = { E: [1, 0], W: [-1, 0], N: [0, 1], S: [0, -1] };
export const RIGHT_OF: Record<Dir, Dir> = { E: 'S', S: 'W', W: 'N', N: 'E' };
export const LEFT_OF: Record<Dir, Dir> = { E: 'N', N: 'W', W: 'S', S: 'E' };
export const OPPOSITE: Record<Dir, Dir> = { E: 'W', W: 'E', N: 'S', S: 'N' };

export interface SectionConfig {
  lanes: number;
  laneWidth: number;
  shoulder: number;
  sidewalk: number;
  speedLimitMph: number;
  district: string;
}

export interface CityConfig {
  id: string;
  name: string;
  seed: number;
  sections: Record<string, SectionConfig>;
  streets: Array<{ id: string; name: string; axis: 'x' | 'y'; at: number; from: number; to: number; section: string }>;
  controls: Record<string, { type: Control; offset?: number }>;
  geometry: {
    cornerRadius: number;
    crosswalkWidth: number;
    stopLineSetback: number;
    departSetback: number;
    shoulderClearance: number;
    rightTurnRadius: number;
    leftTurnRadius: number;
    pathSpacing: number;
  };
  signalTiming: { green: number; yellow: number; allRed: number };
}

export interface Street {
  id: string;
  name: string;
  /** 'x': runs east-west at y = at. 'y': runs north-south at x = at. */
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
  section: SectionConfig;
  /** Centreline to curb. */
  halfWidth: number;
  speedLimit: number;
  speedLimitMph: number;
}

export interface Intersection {
  id: string;
  x: number;
  y: number;
  ew: Street;
  ns: Street;
  arms: Dir[];
  kind: 'cross' | 'tee' | 'corner';
  control: Control;
  /** Arms whose approaching traffic faces a stop sign. */
  stopArms: Dir[];
  signalOffset: number;
  box: Rect;
}

export type EdgeKind = 'lane' | 'connector' | 'shoulder';

export interface Edge {
  id: string;
  kind: EdgeKind;
  path: Polyline;
  speedLimit: number;
  speedLimitMph: number;
  street?: Street;
  /** Travel direction (lanes and shoulders). */
  dir?: Dir;
  laneIndex?: number;
  laneCount?: number;
  /** Segment id, for lanes and shoulders. */
  segment?: string;
  /** Lanes: the intersection this lane approaches, and the arm it arrives on. */
  approach?: { intersection: Intersection; arm: Dir };
  /** Lanes: the intersection this lane departs, and the arm it leaves by. */
  depart?: { intersection: Intersection; arm: Dir };
  /** Connectors: where and which way. */
  intersection?: Intersection;
  movement?: Movement;
  from?: string;
  to?: string;
  next: string[];
  /** Lanes: lateral bounds of the lane, relative to its centreline. */
  halfWidth: number;
  district?: string;
}

export interface Crosswalk {
  id: string;
  intersection: Intersection;
  arm: Dir;
  rect: Rect;
  /** Axis pedestrians walk along. */
  axis: 'x' | 'y';
  /** Ends of the walking line, curb to curb. */
  a: Pt;
  b: Pt;
}

export interface StopLine {
  intersection: Intersection;
  arm: Dir;
  a: Pt;
  b: Pt;
  kind: 'stop' | 'signal' | 'yield-free';
}

export interface Block {
  id: string;
  rect: Rect;
  curb: Pt[];
  /** Which street lies on each side. */
  sides: Partial<Record<Dir, Street>>;
  district: string;
}

export interface SegmentRegion {
  id: string;
  street: Street;
  /** Curb-to-curb rectangle between the two intersection boxes. */
  rect: Rect;
}

export interface City {
  config: CityConfig;
  streets: Map<string, Street>;
  intersections: Map<string, Intersection>;
  edges: Map<string, Edge>;
  lanes: Edge[];
  shoulders: Edge[];
  connectors: Edge[];
  crosswalks: Crosswalk[];
  stopLines: StopLine[];
  blocks: Block[];
  segments: SegmentRegion[];
  outer: { rect: Rect; curb: Pt[] };
  signalCycle: number;
}

function laneLine(st: Street, dir: Dir, offset: number, a: number, b: number): Pt[] {
  const r = VEC[RIGHT_OF[dir]];
  if (st.axis === 'x') return [[a, st.at + r[1] * offset], [b, st.at + r[1] * offset]];
  return [[st.at + r[0] * offset, a], [st.at + r[0] * offset, b]];
}

function intersectionId(ew: Street, ns: Street): string {
  return `${ew.id}-${ns.id}`;
}

export function buildCity(config: CityConfig): City {
  const g = config.geometry;
  const streets = new Map<string, Street>();
  for (const s of config.streets) {
    const section = config.sections[s.section];
    if (!section) throw new Error(`Unknown street section ${s.section}`);
    streets.set(s.id, {
      ...s,
      section,
      halfWidth: section.lanes * section.laneWidth + section.shoulder,
      speedLimit: toMps(section.speedLimitMph),
      speedLimitMph: section.speedLimitMph,
    });
  }
  const ews = [...streets.values()].filter((s) => s.axis === 'x').sort((a, b) => a.at - b.at);
  const nss = [...streets.values()].filter((s) => s.axis === 'y').sort((a, b) => a.at - b.at);

  const intersections = new Map<string, Intersection>();
  for (const ew of ews) {
    for (const ns of nss) {
      const x = ns.at;
      const y = ew.at;
      if (x < ew.from || x > ew.to || y < ns.from || y > ns.to) continue;
      const arms: Dir[] = [];
      if (y < ns.to) arms.push('N');
      if (x < ew.to) arms.push('E');
      if (y > ns.from) arms.push('S');
      if (x > ew.from) arms.push('W');
      const kind = arms.length === 4 ? 'cross' : arms.length === 3 ? 'tee' : 'corner';
      const id = intersectionId(ew, ns);
      const listed = config.controls[id];
      let control: Control = listed?.type ?? (kind === 'cross' ? 'all-way-stop' : kind === 'tee' ? 'stop-minor' : 'none');
      let stopArms: Dir[] = [];
      if (control === 'all-way-stop') stopArms = [...arms];
      if (control === 'stop-minor') {
        // The stem is the street with a single arm here.
        const ewArms = arms.filter((a) => a === 'E' || a === 'W');
        const nsArms = arms.filter((a) => a === 'N' || a === 'S');
        stopArms = ewArms.length === 1 ? ewArms : nsArms.length === 1 ? nsArms : [];
        if (stopArms.length === 0) control = 'all-way-stop';
        if (control === 'all-way-stop') stopArms = [...arms];
      }
      intersections.set(id, {
        id,
        x,
        y,
        ew,
        ns,
        arms,
        kind,
        control,
        stopArms,
        signalOffset: listed?.offset ?? 0,
        box: { x0: x - ns.halfWidth, x1: x + ns.halfWidth, y0: y - ew.halfWidth, y1: y + ew.halfWidth },
      });
    }
  }

  const edges = new Map<string, Edge>();
  const lanes: Edge[] = [];
  const shoulders: Edge[] = [];
  const connectors: Edge[] = [];
  const segments: SegmentRegion[] = [];
  /** Lanes arriving at an intersection, keyed `${intersection}:${arm}`. */
  const arriving = new Map<string, Edge[]>();
  /** Lanes leaving an intersection, keyed `${intersection}:${arm}`. */
  const leaving = new Map<string, Edge[]>();
  const push = (m: Map<string, Edge[]>, k: string, e: Edge) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };

  for (const st of streets.values()) {
    const along = [...intersections.values()]
      .filter((i) => (st.axis === 'x' ? i.ew === st : i.ns === st))
      .sort((a, b) => (st.axis === 'x' ? a.x - b.x : a.y - b.y));
    const sec = st.section;
    for (let k = 0; k + 1 < along.length; k++) {
      const ia = along[k]!;
      const ib = along[k + 1]!;
      const segId = `${st.id}#${k}`;
      // Box edges facing each other along the street.
      const ea = st.axis === 'x' ? ia.box.x1 : ia.box.y1;
      const eb = st.axis === 'x' ? ib.box.x0 : ib.box.y0;
      segments.push({
        id: segId,
        street: st,
        rect:
          st.axis === 'x'
            ? { x0: ea, x1: eb, y0: st.at - st.halfWidth, y1: st.at + st.halfWidth }
            : { x0: st.at - st.halfWidth, x1: st.at + st.halfWidth, y0: ea, y1: eb },
      });
      const plus: Dir = st.axis === 'x' ? 'E' : 'N';
      const minus: Dir = st.axis === 'x' ? 'W' : 'S';
      for (const dir of [plus, minus]) {
        const forward = dir === plus;
        const fromI = forward ? ia : ib;
        const toI = forward ? ib : ia;
        const departArm: Dir = dir;
        const approachArm: Dir = OPPOSITE[dir];
        const start = forward ? ea + g.departSetback : eb - g.departSetback;
        const end = forward ? eb - g.stopLineSetback : ea + g.stopLineSetback;
        for (let lane = 0; lane < sec.lanes; lane++) {
          const e: Edge = {
            id: `${st.id}.${dir}${lane}#${k}`,
            kind: 'lane',
            path: polyline(laneLine(st, dir, (lane + 0.5) * sec.laneWidth, start, end)),
            speedLimit: st.speedLimit,
            speedLimitMph: st.speedLimitMph,
            street: st,
            dir,
            laneIndex: lane,
            laneCount: sec.lanes,
            segment: segId,
            approach: { intersection: toI, arm: approachArm },
            depart: { intersection: fromI, arm: departArm },
            next: [],
            halfWidth: sec.laneWidth / 2,
            district: sec.district,
          };
          edges.set(e.id, e);
          lanes.push(e);
          push(arriving, `${toI.id}:${approachArm}`, e);
          push(leaving, `${fromI.id}:${departArm}`, e);
        }
        if (sec.shoulder > 0) {
          const s0 = forward ? ea + g.shoulderClearance : eb - g.shoulderClearance;
          const s1 = forward ? eb - g.shoulderClearance : ea + g.shoulderClearance;
          const e: Edge = {
            id: `${st.id}.${dir}P#${k}`,
            kind: 'shoulder',
            path: polyline(laneLine(st, dir, sec.lanes * sec.laneWidth + sec.shoulder / 2, s0, s1)),
            speedLimit: st.speedLimit,
            speedLimitMph: st.speedLimitMph,
            street: st,
            dir,
            laneIndex: sec.lanes,
            laneCount: sec.lanes,
            segment: segId,
            approach: { intersection: toI, arm: approachArm },
            depart: { intersection: fromI, arm: departArm },
            next: [],
            halfWidth: sec.shoulder / 2,
            district: sec.district,
          };
          edges.set(e.id, e);
          shoulders.push(e);
        }
      }
    }
  }

  for (const I of intersections.values()) {
    for (const arm of I.arms) {
      const incoming = arriving.get(`${I.id}:${arm}`) ?? [];
      const dIn = OPPOSITE[arm];
      for (const lane of incoming) {
        const options: Array<[Movement, Dir]> = [
          ['straight', dIn],
          ['right', RIGHT_OF[dIn]],
          ['left', LEFT_OF[dIn]],
        ];
        for (const [movement, outArm] of options) {
          if (!I.arms.includes(outArm)) continue;
          const outs = leaving.get(`${I.id}:${outArm}`) ?? [];
          if (outs.length === 0) continue;
          const n = lane.laneCount!;
          const k = lane.laneIndex!;
          if (movement === 'right' && k !== n - 1) continue;
          if (movement === 'left' && k !== 0) continue;
          const nOut = outs.length;
          const target =
            movement === 'right'
              ? outs.find((o) => o.laneIndex === nOut - 1)
              : movement === 'left'
                ? outs.find((o) => o.laneIndex === 0)
                : outs.find((o) => o.laneIndex === Math.min(k, nOut - 1));
          if (!target) continue;
          const path = connectorPath(lane, target, movement, g);
          const e: Edge = {
            id: `${I.id}:${lane.id}>${target.id}`,
            kind: 'connector',
            path,
            speedLimit: Math.min(lane.speedLimit, target.speedLimit),
            speedLimitMph: Math.min(lane.speedLimitMph, target.speedLimitMph),
            intersection: I,
            movement,
            from: lane.id,
            to: target.id,
            next: [target.id],
            halfWidth: Math.min(lane.halfWidth, target.halfWidth),
          };
          edges.set(e.id, e);
          connectors.push(e);
          lane.next.push(e.id);
        }
      }
    }
  }

  const crosswalks: Crosswalk[] = [];
  const stopLines: StopLine[] = [];
  for (const I of intersections.values()) {
    if (I.kind === 'corner') continue;
    for (const arm of I.arms) {
      const st = arm === 'E' || arm === 'W' ? I.ew : I.ns;
      const hw = st.halfWidth;
      const w = g.crosswalkWidth;
      let rect: Rect;
      let a: Pt;
      let b: Pt;
      if (arm === 'E') {
        rect = { x0: I.box.x1, x1: I.box.x1 + w, y0: I.y - hw, y1: I.y + hw };
        a = [I.box.x1 + w / 2, I.y - hw];
        b = [I.box.x1 + w / 2, I.y + hw];
      } else if (arm === 'W') {
        rect = { x0: I.box.x0 - w, x1: I.box.x0, y0: I.y - hw, y1: I.y + hw };
        a = [I.box.x0 - w / 2, I.y - hw];
        b = [I.box.x0 - w / 2, I.y + hw];
      } else if (arm === 'N') {
        rect = { x0: I.x - hw, x1: I.x + hw, y0: I.box.y1, y1: I.box.y1 + w };
        a = [I.x - hw, I.box.y1 + w / 2];
        b = [I.x + hw, I.box.y1 + w / 2];
      } else {
        rect = { x0: I.x - hw, x1: I.x + hw, y0: I.box.y0 - w, y1: I.box.y0 };
        a = [I.x - hw, I.box.y0 - w / 2];
        b = [I.x + hw, I.box.y0 - w / 2];
      }
      crosswalks.push({ id: `${I.id}:${arm}`, intersection: I, arm, rect, axis: arm === 'E' || arm === 'W' ? 'y' : 'x', a, b });

      // Stop line across the approach half of the arm.
      const dIn = OPPOSITE[arm];
      const r = VEC[RIGHT_OF[dIn]];
      const set = g.stopLineSetback;
      const edgeAlong = arm === 'E' ? I.box.x1 + set : arm === 'W' ? I.box.x0 - set : arm === 'N' ? I.box.y1 + set : I.box.y0 - set;
      const curbOff = st.section.lanes * st.section.laneWidth;
      const kind: StopLine['kind'] = I.control === 'signal' ? 'signal' : I.stopArms.includes(arm) ? 'stop' : 'yield-free';
      if (st.axis === 'x') {
        stopLines.push({ intersection: I, arm, kind, a: [edgeAlong, I.y], b: [edgeAlong, I.y + r[1] * curbOff] });
      } else {
        stopLines.push({ intersection: I, arm, kind, a: [I.x, edgeAlong], b: [I.x + r[0] * curbOff, edgeAlong] });
      }
    }
  }

  const blocks: Block[] = [];
  const sp = g.pathSpacing;
  for (let j = 0; j + 1 < ews.length; j++) {
    for (let i = 0; i + 1 < nss.length; i++) {
      const south = ews[j]!;
      const north = ews[j + 1]!;
      const west = nss[i]!;
      const east = nss[i + 1]!;
      const rect = { x0: west.at + west.halfWidth, x1: east.at - east.halfWidth, y0: south.at + south.halfWidth, y1: north.at - north.halfWidth };
      const sides = { S: south, N: north, W: west, E: east };
      const business = Object.values(sides).some((s) => s.section.district === 'business');
      blocks.push({
        id: `block-${i}-${j}`,
        rect,
        curb: roundedRect(rect.x0, rect.y0, rect.x1, rect.y1, g.cornerRadius, sp),
        sides,
        district: business ? 'business' : 'residential',
      });
    }
  }
  const w0 = nss[0]!;
  const w1 = nss[nss.length - 1]!;
  const s0 = ews[0]!;
  const s1 = ews[ews.length - 1]!;
  const outerRect = { x0: w0.at - w0.halfWidth, x1: w1.at + w1.halfWidth, y0: s0.at - s0.halfWidth, y1: s1.at + s1.halfWidth };
  const outerR = g.cornerRadius + w0.halfWidth + s0.halfWidth;

  const { green, yellow, allRed } = config.signalTiming;
  return {
    config,
    streets,
    intersections,
    edges,
    lanes,
    shoulders,
    connectors,
    crosswalks,
    stopLines,
    blocks,
    segments,
    outer: { rect: outerRect, curb: roundedRect(outerRect.x0, outerRect.y0, outerRect.x1, outerRect.y1, outerR, sp) },
    signalCycle: 2 * (green + yellow + allRed),
  };
}

function connectorPath(lane: Edge, target: Edge, movement: Movement, g: CityConfig['geometry']): Polyline {
  const pin = endPoint(lane.path);
  const pout = startPoint(target.path);
  if (movement === 'straight') return polyline([pin, pout]);
  const din = VEC[lane.dir!];
  const dout = VEC[target.dir!];
  // Corner where the two lane lines cross.
  const K: Pt = din[0] !== 0 ? [pout[0], pin[1]] : [pin[0], pout[1]];
  const reachIn = (K[0] - pin[0]) * din[0] + (K[1] - pin[1]) * din[1];
  const reachOut = (pout[0] - K[0]) * dout[0] + (pout[1] - K[1]) * dout[1];
  const pref = movement === 'right' ? g.rightTurnRadius : g.leftTurnRadius;
  const R = Math.min(pref, reachIn, reachOut);
  const tin: Pt = [K[0] - din[0] * R, K[1] - din[1] * R];
  const tout: Pt = [K[0] + dout[0] * R, K[1] + dout[1] * R];
  const n = movement === 'right' ? VEC[RIGHT_OF[lane.dir!]] : VEC[LEFT_OF[lane.dir!]];
  const c: Pt = [tin[0] + n[0] * R, tin[1] + n[1] * R];
  const a0 = datan2(tin[1] - c[1], tin[0] - c[0]);
  let a1 = datan2(tout[1] - c[1], tout[0] - c[0]);
  if (movement === 'right' && a1 > a0) a1 -= 2 * PI;
  if (movement === 'left' && a1 < a0) a1 += 2 * PI;
  return polyline([pin, ...arcPoints(c[0], c[1], R, a0, a1, g.pathSpacing), pout]);
}

export function startPoint(p: Polyline): Pt {
  return [p.xy[0]!, p.xy[1]!];
}

export function endPoint(p: Polyline): Pt {
  return [p.xy[(p.count - 1) * 2]!, p.xy[(p.count - 1) * 2 + 1]!];
}

export function headingOf(dir: Dir): number {
  return dir === 'E' ? 0 : dir === 'N' ? PI / 2 : dir === 'W' ? PI : -PI / 2;
}

/** The intersection whose box contains the point, if any. */
export function intersectionAt(city: City, x: number, y: number, pad = 0): Intersection | undefined {
  for (const I of city.intersections.values()) if (inRect(I.box, x, y, pad)) return I;
  return undefined;
}

/** The segment (curb-to-curb, between boxes) containing the point. */
export function segmentAt(city: City, x: number, y: number): SegmentRegion | undefined {
  for (const s of city.segments) if (inRect(s.rect, x, y)) return s;
  return undefined;
}

/**
 * Which travel lane or shoulder a point sits in, by lateral position across its
 * segment. Returns the lane on the correct side for its direction; callers
 * compare the heading to tell wrong-way driving.
 */
export function laneAt(city: City, x: number, y: number): Edge | undefined {
  const seg = segmentAt(city, x, y);
  if (!seg) return undefined;
  const st = seg.street;
  const offset = st.axis === 'x' ? y - st.at : x - st.at;
  // Positive offset is north (x-streets) or east (y-streets).
  const dir: Dir = st.axis === 'x' ? (offset < 0 ? 'E' : 'W') : offset > 0 ? 'N' : 'S';
  const a = Math.abs(offset);
  const sec = st.section;
  let laneIdx = a < sec.lanes * sec.laneWidth ? Math.floor(a / sec.laneWidth) : sec.lanes;
  const k = seg.id.split('#')[1];
  if (laneIdx === sec.lanes) {
    // The curb lane only counts where parking is allowed; near corners it is road.
    const shoulder = city.edges.get(`${st.id}.${dir}P#${k}`);
    const along = st.axis === 'x' ? x : y;
    const a0 = shoulder ? (st.axis === 'x' ? startPoint(shoulder.path)[0] : startPoint(shoulder.path)[1]) : 0;
    const a1 = shoulder ? (st.axis === 'x' ? endPoint(shoulder.path)[0] : endPoint(shoulder.path)[1]) : 0;
    if (!shoulder || along < Math.min(a0, a1) || along > Math.max(a0, a1)) laneIdx = sec.lanes - 1;
    else return shoulder;
  }
  return city.edges.get(`${st.id}.${dir}${laneIdx}#${k}`);
}

/** Lateral offset of a point from a straight lane's centreline (positive = left of travel). */
export function lateralInLane(lane: Edge, x: number, y: number): number {
  const d = VEC[lane.dir!];
  const p = startPoint(lane.path);
  return d[0] * (y - p[1]) - d[1] * (x - p[0]);
}

export type SignalColor = 'green' | 'yellow' | 'red';

/** Signal colour facing traffic arriving on `arm` at time t. */
export function signalState(city: City, I: Intersection, arm: Dir, t: number, extraOffset = 0): SignalColor {
  const { green, yellow, allRed } = city.config.signalTiming;
  const half = green + yellow + allRed;
  let p = (t + I.signalOffset + extraOffset) % city.signalCycle;
  if (p < 0) p += city.signalCycle;
  const ns = arm === 'N' || arm === 'S';
  const local = ns ? p : (p + half) % city.signalCycle;
  if (local < green) return 'green';
  if (local < green + yellow) return 'yellow';
  return 'red';
}

/** Seconds of green (or yellow) left for that arm, 0 when red. */
export function signalTimeLeft(city: City, I: Intersection, arm: Dir, t: number, extraOffset = 0): number {
  const { green, yellow, allRed } = city.config.signalTiming;
  const half = green + yellow + allRed;
  let p = (t + I.signalOffset + extraOffset) % city.signalCycle;
  if (p < 0) p += city.signalCycle;
  const ns = arm === 'N' || arm === 'S';
  const local = ns ? p : (p + half) % city.signalCycle;
  return local < green + yellow ? green + yellow - local : 0;
}

export function dirOfHeading(h: number): Dir {
  const c = dcos(h);
  const s = dsin(h);
  if (Math.abs(c) >= Math.abs(s)) return c >= 0 ? 'E' : 'W';
  return s >= 0 ? 'N' : 'S';
}

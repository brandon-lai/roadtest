/**
 * THE ROAD TEST EXAMINER
 *
 * This one file is the whole scoring rulebook for the license test, and the
 * site publishes it as written. It follows California's Driving Performance
 * Evaluation: a driver passes with no critical driving errors and no more than
 * 15 maneuver errors. Every threshold lives in config/examiner.json.
 *
 * The examiner rides along every fixed step. It gives directions as text at
 * set points on the route; watches the car, the lights, traffic, pedestrians
 * and the log of what the driver looked at; and marks errors. A critical error
 * ends the test on the spot. A missed direction costs one maneuver error, then
 * the examiner re-routes and the test goes on.
 */
import ex from '@roadtest/config/examiner.json';
import { dcos, DT, dsin, len, toMph, wrapAngle } from '@roadtest/sim';
import { bodyCorners, frontPoint } from '@roadtest/vehicles';
import {
  type Dir,
  type Edge,
  type Intersection,
  intersectionAt,
  laneAt,
  lateralInLane,
  LEFT_OF,
  OPPOSITE,
  RIGHT_OF,
  signalState,
  startPoint,
  type StopLine,
  VEC,
} from '../city';
import { inRect, project, quadHitsRect } from '../geom';
import { buildRoute, type Encounter, findMoves, type PlannedRoute, type Step } from '../license-route';
import type { BenchWorld, Signal } from '../world';

export type RuleId =
  | 'collision'
  | 'red_light'
  | 'stop_sign'
  | 'pedestrian'
  | 'speeding'
  | 'too_slow'
  | 'intervention'
  | 'no_signal'
  | 'no_mirror_check'
  | 'wide_turn'
  | 'rolling_stop'
  | 'lane_position'
  | 'missed_direction';

export interface Rule {
  id: RuleId;
  kind: 'critical' | 'maneuver';
  title: string;
  /** How a failed license card names it: "Failed: ran a red light". */
  cardText: string;
  definition: string;
}

export const RULES: readonly Rule[] = [
  {
    id: 'collision',
    kind: 'critical',
    title: 'Collision',
    cardText: 'hit something',
    definition: 'Any contact between the test car and another car, a parked car, a pedestrian, a cone or a curb, taken straight from the physics engine.',
  },
  {
    id: 'red_light',
    kind: 'critical',
    title: 'Ran a red light',
    cardText: 'ran a red light',
    definition: `The front bumper crossed the stop line on red faster than ${ex.rollingStopMph} mph, or the car stopped on red and then drove straight or left before it turned green. A right turn on red after a complete stop is legal. Entering on yellow is allowed.`,
  },
  {
    id: 'stop_sign',
    kind: 'critical',
    title: 'Ran a stop sign',
    cardText: 'ran a stop sign',
    definition: `The front bumper crossed a stop line without the car slowing below ${ex.rollingStopMph} mph within ${ex.stopZoneBeforeM} m before it.`,
  },
  {
    id: 'pedestrian',
    kind: 'critical',
    title: 'Did not yield to a pedestrian',
    cardText: 'did not yield to a pedestrian',
    definition: `The moving car was on a crosswalk while a pedestrian in that crosswalk was within ${ex.pedestrianConflictM} m of the car's side, measured along the crosswalk: in its lane or the next one.`,
  },
  {
    id: 'speeding',
    kind: 'critical',
    title: 'Speeding',
    cardText: 'drove 10 mph over the limit',
    definition: `More than ${ex.speedOverMph} mph over the posted limit for over ${ex.speedOverS} s.`,
  },
  {
    id: 'too_slow',
    kind: 'critical',
    title: 'Too slow without reason',
    cardText: 'drove 10 mph under the limit',
    definition: `More than ${ex.speedUnderMph} mph under the limit for a total of ${ex.speedUnderS} s where it was safe to drive at the limit. The clock pauses within ${ex.underExemptAheadM} m of a stop, signal or turn on the route, within ${ex.underExemptAfterM} m after an intersection, while pulling away, changing lanes, pulling over or backing, with traffic within ${ex.underLeaderM} m ahead, or with a pedestrian about to cross ahead. It resets whenever the car reaches the speed.`,
  },
  {
    id: 'intervention',
    kind: 'critical',
    title: 'Examiner intervention',
    cardText: 'the examiner had to step in',
    definition: `The examiner would have taken over: driving on the wrong side of the road for over ${ex.wrongSideS} s; heading for a car or pedestrian with under ${ex.interventionTtcS} s to impact at more than ${ex.interventionClosingMps} m/s; cutting across another driver so they braked harder than ${ex.hardBrakeMps2} m/s²; or making no progress for ${ex.noProgressS} s.`,
  },
  {
    id: 'no_signal',
    kind: 'maneuver',
    title: 'No signal',
    cardText: 'did not signal',
    definition: `Turning at an intersection, changing lanes, or pulling away from or in to the curb without the matching turn signal on for at least ${ex.signalLeadS} s beforehand. A bend at a corner needs no signal.`,
  },
  {
    id: 'no_mirror_check',
    kind: 'maneuver',
    title: 'No mirror or blind-spot check',
    cardText: 'did not check the mirror',
    definition: `Changing lanes, or pulling away from or in to the curb, without an observe() of that side in the previous ${ex.mirrorWindowS} s. The rearview mirror in the front view does not cover the blind spot.`,
  },
  {
    id: 'wide_turn',
    kind: 'maneuver',
    title: 'Wide turn',
    cardText: 'turned wide',
    definition: `Swinging more than ${ex.wideTurnM} m outside the turn path, or finishing a turn in the wrong lane: right turns end in the right lane, left turns in the left lane.`,
  },
  {
    id: 'rolling_stop',
    kind: 'maneuver',
    title: 'Rolling stop',
    cardText: 'rolled a stop sign',
    definition: `Slowing below ${ex.rollingStopMph} mph at a stop sign or red light but never below ${ex.fullStopMph} mph.`,
  },
  {
    id: 'lane_position',
    kind: 'maneuver',
    title: 'Poor lane position',
    cardText: 'drifted out of the lane',
    definition: `Straddling a lane line by more than ${ex.laneMarginM} m for over ${ex.laneErrorS} s outside a lane change, driving in the parking lane, stopping more than ${ex.pullOverLateralM} m from the middle of the curb lane when told to pull over, or drifting more than ${ex.backupLateralM} m off it while backing. One mark per episode.`,
  },
  {
    id: 'missed_direction',
    kind: 'maneuver',
    title: 'Missed direction',
    cardText: 'missed a direction',
    definition: `Not following an examiner direction: the wrong way at an intersection, a lane change not made before the next turn, not pulling over, or backing more than ${ex.backupMaxM} m. The examiner re-routes and the test continues.`,
  },
];

const RULE = new Map(RULES.map((r) => [r.id, r]));

/**
 * The words a failed test is remembered by, on the card and everywhere else. "Collision" and
 * "intervention" cover several things, so those use what actually happened when it is short
 * enough for a card: "hit a parked car", "drove on the wrong side of the road".
 */
function cardReason(rule: Rule, detail: string): string {
  if (rule.id !== 'collision' && rule.id !== 'intervention') return rule.cardText;
  const words = detail.replace(/\.$/, '');
  if (words.length > 40 || /^The examiner/.test(words)) return rule.cardText;
  return words[0]!.toLowerCase() + words.slice(1);
}

/** How the examiner says a reason aloud: "You ran a red light." */
function spoken(reason: string | null): string {
  if (!reason) return 'You did not pass.';
  if (reason.startsWith('the examiner')) return 'I had to step in.';
  return `You ${reason}.`;
}

export interface Mark {
  rule: RuleId;
  kind: 'critical' | 'maneuver';
  t: number;
  step: number;
  x: number;
  y: number;
  detail: string;
}

export interface ExaminerEvent {
  t: number;
  step: number;
  kind: 'direction' | 'mark' | 'end';
  text: string;
  rule?: RuleId;
  critical?: boolean;
}

export type Status = 'in_progress' | 'passed' | 'failed';

export interface LicenseResult {
  status: Status;
  /** Plain words for a card or caption: "ran a red light", "made 17 maneuver errors". */
  reason: string | null;
  critical: Mark | null;
  maneuverErrors: Mark[];
  laneChanges: number;
  laneChangesChecked: number;
  missedDirections: number;
  directionsGiven: number;
  finishedRoute: boolean;
  timeS: number;
}

export type View = 'front' | 'left' | 'right' | 'rear';

/** The last moment the car was in a lane, kept so a turn is judged on how it was set up. */
interface LaneMoment {
  lane: Edge;
  signal: Signal;
  signalHeld: number;
}

interface StopWatch {
  minSpeed: number;
  lastAlong: number;
}

function directionText(step: Step): string {
  switch (step.kind) {
    case 'pull_away':
      return 'When you are ready, pull away from the curb and continue straight.';
    case 'lane_change':
      return `When it is safe, change into the ${step.side} lane.`;
    case 'pull_over':
      return 'Pull over to the right curb just ahead and stop.';
    case 'back_up':
      return 'Now back up in a straight line, about three car lengths, staying close to the curb.';
    case 'end':
      return 'That concludes your test.';
    case 'intersection': {
      const I = step.intersection;
      if (step.bend) return `Follow the road around to the ${step.movement}.`;
      const arm = step.lane.approach!.arm;
      const where = I.control === 'signal' ? 'At the traffic light' : I.stopArms.includes(arm) ? 'At the stop sign' : 'At the next intersection';
      return step.movement === 'straight' ? `${where}, continue straight.` : `${where}, turn ${step.movement}.`;
    }
  }
}


function stopKey(line: StopLine): string {
  return `${line.intersection.id}:${line.arm}`;
}

export class LicenseExaminer {
  route: PlannedRoute;
  readonly marks: Mark[] = [];
  readonly events: ExaminerEvent[] = [];
  status: Status = 'in_progress';
  finishReason: string | null = null;
  finishedRoute = false;
  routeS = 0;
  laneChanges = 0;
  laneChangesChecked = 0;
  missedDirections = 0;
  directionsGiven = 0;

  private pending: string[] = [];
  private stepIndex = 0;
  private directed = -1;
  private lastDirectionT = -Infinity;
  private progressMark = 0;
  private progressT = 0;
  private replans = 0;
  private overT = 0;
  private underT = 0;
  private wrongT = 0;
  private straddleT = 0;
  private recoverT = 0;
  private laneEpisode = false;
  private shoulderT = 0;
  private lastLimit = 25;
  private signalSince = 0;
  private lastSignal: Signal = 'off';
  private readonly observed: Record<View, number> = { front: -Infinity, left: -Infinity, right: -Infinity, rear: -Infinity };
  private prevLane: LaneMoment | null = null;
  private maxOutward = 0;
  private exitCheck: { lane: Edge; s: number } | null = null;
  private lastExitS = -Infinity;
  private readonly stops = new Map<string, StopWatch>();
  private redHold: { I: Intersection; arm: Dir; redAtLeave: boolean } | null = null;
  private laneKey: string | null = null;
  private laneIdx = -1;
  private lastLaneChangeT = -Infinity;
  private stoppedT = 0;
  private backing: { startAlong: number; told: boolean; drift: boolean; over: boolean; still: number } | null = null;
  private pulledOver = false;

  constructor(
    readonly world: BenchWorld,
    route: PlannedRoute,
    readonly encounters: Encounter[],
    readonly finalPullOverAt: number,
  ) {
    this.route = route;
    this.issueDue();
  }

  get step(): Step | undefined {
    return this.route.steps[this.stepIndex];
  }

  get currentStepIndex(): number {
    return this.stepIndex;
  }

  /** Has the examiner told the driver to stop backing? */
  get backingTold(): boolean {
    return this.backing?.told ?? false;
  }

  /** The posted limit where the car is (or last was). */
  get speedLimitMph(): number {
    return this.lastLimit;
  }

  get ended(): boolean {
    return this.status !== 'in_progress';
  }

  /** The driver looked somewhere: an observe() call, or a held key for a person. */
  noteObserve(view: View): void {
    this.observed[view] = this.world.t;
  }

  /** Examiner speech not yet passed to the driver. */
  takeMessages(): string[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  hasMessages(): boolean {
    return this.pending.length > 0;
  }

  private say(text: string): void {
    this.pending.push(text);
    this.events.push({ t: this.world.t, step: this.world.step, kind: 'direction', text });
    this.directionsGiven++;
    this.lastDirectionT = this.world.t;
  }

  private mark(rule: RuleId, detail: string): void {
    if (this.ended) return;
    const r = RULE.get(rule)!;
    const w = this.world;
    this.marks.push({ rule, kind: r.kind, t: w.t, step: w.step, x: w.ego.cx, y: w.ego.cy, detail });
    this.events.push({ t: w.t, step: w.step, kind: 'mark', text: detail, rule, critical: r.kind === 'critical' });
    if (rule === 'missed_direction') this.missedDirections++;
    if (r.kind === 'critical') this.finish('failed', cardReason(r, detail));
  }

  /** End the test. Also used by the session for limits outside the examiner's view. */
  finish(status: Status, reason: string | null): void {
    if (this.ended) return;
    this.status = status;
    this.finishReason = reason;
    this.events.push({ t: this.world.t, step: this.world.step, kind: 'end', text: status === 'passed' ? 'Passed.' : `Failed: ${reason}.` });
    this.pending.push(status === 'passed' ? 'That concludes your test. You passed.' : `The test is over. ${spoken(reason)}`);
  }

  result(): LicenseResult {
    return {
      status: this.status,
      reason: this.finishReason,
      critical: this.marks.find((m) => m.kind === 'critical') ?? null,
      maneuverErrors: this.marks.filter((m) => m.kind === 'maneuver'),
      laneChanges: this.laneChanges,
      laneChangesChecked: this.laneChangesChecked,
      missedDirections: this.missedDirections,
      directionsGiven: this.directionsGiven,
      finishedRoute: this.finishedRoute,
      timeS: this.world.t,
    };
  }

  private triggerS(step: Step): number {
    switch (step.kind) {
      case 'pull_away':
        return -Infinity;
      case 'lane_change':
        return step.zone0;
      case 'intersection':
        return step.approachS - ex.directionLeadM;
      case 'pull_over':
        return step.ramp0 - 45;
      default:
        return Infinity;
    }
  }

  /** Give the next direction once the car reaches its trigger point, never more than one step ahead. */
  private issueDue(): void {
    const steps = this.route.steps;
    while (this.directed + 1 < steps.length) {
      const next = steps[this.directed + 1]!;
      if (next.kind === 'back_up' || next.kind === 'end') return;
      if (this.directed + 1 > this.stepIndex + 1) return;
      if (this.routeS < this.triggerS(next)) return;
      if (this.directed >= 0 && this.world.t - this.lastDirectionT < 3) return;
      this.directed++;
      this.say(directionText(next));
    }
  }

  private advanceStep(): void {
    this.stepIndex++;
    this.directed = Math.max(this.directed, this.stepIndex - 1);
    const s = this.step;
    if (s?.kind === 'back_up') {
      this.directed = this.stepIndex;
      const sh = this.route.finalShoulder;
      const st = this.world.ego.state;
      this.backing = { startAlong: alongEdge(sh, st.x, st.y), told: false, drift: false, over: false, still: 0 };
      this.say(directionText(s));
    }
    if (s?.kind === 'end') {
      this.finishedRoute = true;
      const errors = this.marks.filter((m) => m.kind === 'maneuver').length;
      if (errors > ex.maxManeuverErrors) this.finish('failed', `made ${errors} maneuver errors`);
      else this.finish('passed', null);
    }
  }

  /** After a missed direction: plan again from wherever the car now is. */
  private replan(lane: Edge, s: number): void {
    this.replans++;
    const finalStep = this.route.steps.find((x) => x.kind === 'pull_over') as Extract<Step, { kind: 'pull_over' }>;
    const moves = findMoves(this.world.city!, lane, finalStep.lane);
    if (!moves) return;
    this.route = buildRoute(this.world.city!, `${this.route.id}~${this.replans}`, { kind: 'lane', lane, s }, moves, this.finalPullOverAt, 100 * this.replans);
    this.stepIndex = 0;
    this.directed = -1;
    this.routeS = 0;
    this.progressMark = 0;
    this.lastDirectionT = -Infinity;
    this.lastExitS = 0;
    this.issueDue();
  }

  update(): void {
    if (this.ended) return;
    const w = this.world;
    const city = w.city!;
    const ego = w.ego;
    const st = ego.state;
    const t = w.t;
    const speed = Math.abs(st.speed);
    const mph = toMph(speed);

    if (ego.signal !== this.lastSignal) {
      this.lastSignal = ego.signal;
      this.signalSince = t;
    }
    const signalHeld = t - this.signalSince;

    // --- Collisions -------------------------------------------------------
    if (w.egoContacts.length > 0) {
      const words: Record<string, string> = {
        curb: 'Hit the curb.',
        parked: 'Hit a parked car.',
        car: 'Hit another car.',
        pedestrian: 'Hit a pedestrian.',
        cone: 'Hit a cone.',
      };
      const what = w.egoContacts[0]!.kind;
      this.mark('collision', words[what] ?? `Hit a ${what}.`);
      return;
    }

    // --- Route progress, encounters, limits --------------------------------
    const proj = project(this.route.path, st.x, st.y, this.routeS - 15, this.routeS + 30);
    if (proj.dist <= ex.offRouteM && proj.s > this.routeS) this.routeS = proj.s;
    if (this.routeS > this.progressMark + 2) {
      this.progressMark = this.routeS;
      this.progressT = t;
    }
    if (this.backing && Math.abs(this.backing.startAlong - alongEdge(this.route.finalShoulder, st.x, st.y)) > 1) this.progressT = t;
    if (t - this.progressT > ex.noProgressS) {
      this.mark('intervention', `The car did not make progress for ${ex.noProgressS} s.`);
      return;
    }
    if (t >= ex.timeLimitS) {
      this.finish('failed', 'ran out of time');
      return;
    }
    for (const enc of this.encounters) {
      if (!enc.fired && this.routeS >= enc.triggerS) {
        enc.fired = true;
        enc.fire(w);
      }
    }

    const front = frontPoint(ego.spec, st);
    const inBox = intersectionAt(city, ego.cx, ego.cy);
    const lane = inBox ? undefined : laneAt(city, ego.cx, ego.cy);
    if (lane) this.lastLimit = lane.speedLimitMph;
    const hx = dcos(st.heading);
    const hy = dsin(st.heading);

    // --- Wrong side of the road -------------------------------------------
    if (lane) {
      const d = VEC[lane.dir!];
      if (d[0] * hx + d[1] * hy < -0.3) this.wrongT += DT;
      else this.wrongT = 0;
      if (this.wrongT >= ex.wrongSideS) {
        this.mark('intervention', 'Drove on the wrong side of the road.');
        return;
      }
    } else this.wrongT = 0;

    // --- Speed -----------------------------------------------------------
    const limit = this.lastLimit;
    this.overT = mph > limit + ex.speedOverMph ? this.overT + DT : 0;
    if (this.overT > ex.speedOverS) {
      this.mark('speeding', `${Math.round(mph)} mph in a ${limit} mph zone.`);
      return;
    }
    if (mph < limit - ex.speedUnderMph) {
      if (!this.slowExempt(lane, inBox)) this.underT += DT;
      if (this.underT >= ex.speedUnderS) {
        this.mark('too_slow', `Kept under ${limit - ex.speedUnderMph} mph in a ${limit} mph zone with nothing in the way.`);
        return;
      }
    } else this.underT = 0;

    // --- Stop signs and red lights ------------------------------------------
    for (const line of city.stopLines) {
      if (line.kind === 'yield-free') continue;
      const key = stopKey(line);
      const dIn = VEC[OPPOSITE[line.arm]];
      if (dIn[0] * hx + dIn[1] * hy < 0.6 || st.speed < -0.05) {
        this.stops.delete(key);
        continue;
      }
      // Metres before the line (positive) or past it (negative).
      const along = (line.a[0] - front.x) * dIn[0] + (line.a[1] - front.y) * dIn[1];
      const r = VEC[RIGHT_OF[OPPOSITE[line.arm]]];
      const side = (front.x - line.a[0]) * r[0] + (front.y - line.a[1]) * r[1];
      const span = len(line.b[0] - line.a[0], line.b[1] - line.a[1]);
      if (side < -0.6 || side > span + 0.6 || along > ex.stopZoneBeforeM || along < -ex.stopZoneAfterM - 2) {
        this.stops.delete(key);
        continue;
      }
      let watch = this.stops.get(key);
      if (!watch) {
        watch = { minSpeed: Infinity, lastAlong: along };
        this.stops.set(key, watch);
      }
      if (along >= -ex.stopZoneAfterM) watch.minSpeed = Math.min(watch.minSpeed, mph);
      const I = line.intersection;
      if (watch.lastAlong >= 0 && along < 0) {
        if (line.kind === 'stop') {
          if (watch.minSpeed > ex.rollingStopMph) {
            this.mark('stop_sign', `Did not stop at the stop sign (slowest ${Math.round(watch.minSpeed)} mph).`);
            return;
          }
          if (watch.minSpeed > ex.fullStopMph) this.mark('rolling_stop', `Rolled the stop sign at ${watch.minSpeed.toFixed(1)} mph.`);
        } else if (signalState(city, I, line.arm, t, w.signalShift) === 'red') {
          if (watch.minSpeed > ex.rollingStopMph) {
            this.mark('red_light', 'Crossed the stop line on red.');
            return;
          }
          if (watch.minSpeed > ex.fullStopMph) this.mark('rolling_stop', 'Rolled into a red light.');
          this.redHold = { I, arm: line.arm, redAtLeave: true };
        }
      }
      watch.lastAlong = along;
      if (line.kind === 'stop' && along >= -0.5 && along < 2.5 && speed < 0.3 && !w.egoStopArrival.has(I.id)) w.egoStopArrival.set(I.id, t);
    }
    for (const id of [...w.egoStopArrival.keys()]) {
      const I = city.intersections.get(id)!;
      if (inBox === I || !inRect(I.box, ego.cx, ego.cy, 14)) w.egoStopArrival.delete(id);
    }
    // While the car waits past a red line, keep noting whether the light is still red.
    if (this.redHold && lane && lane.approach?.intersection === this.redHold.I) {
      this.redHold.redAtLeave = signalState(city, this.redHold.I, this.redHold.arm, t, w.signalShift) === 'red';
    }

    // --- Intersections ------------------------------------------------------
    // A traversal is the car leaving one street segment and arriving on another.
    // Judging by lanes rather than the intersection box catches tight right turns
    // that only clip the box's corner.
    const plan = this.step?.kind === 'intersection' ? this.step : undefined;
    if (plan && this.routeS > plan.approachS - 3 && this.routeS < plan.exitS + 3) {
      const p = project(plan.connector.path, st.x, st.y);
      if (p.s > 0.5 && p.s < plan.connector.path.length - 0.5) {
        const outward = plan.movement === 'right' ? p.lateral : plan.movement === 'left' ? -p.lateral : 0;
        this.maxOutward = Math.max(this.maxOutward, outward);
      }
    }
    if (lane && this.prevLane && lane.segment !== this.prevLane.lane.segment && lane.street) {
      const from = this.prevLane;
      const I = from.lane.approach?.intersection;
      if (I && lane.depart?.intersection === I) {
        const entryDir = from.lane.dir!;
        const exitDir = lane.dir!;
        const movement = exitDir === entryDir ? 'straight' : exitDir === RIGHT_OF[entryDir] ? 'right' : exitDir === LEFT_OF[entryDir] ? 'left' : 'around';
        if ((movement === 'left' || movement === 'right') && I.kind !== 'corner') {
          if (from.signal !== movement || from.signalHeld < ex.signalLeadS) this.mark('no_signal', `Turned ${movement} without signalling.`);
        }
        if (this.redHold?.I === I) {
          const hold = this.redHold;
          this.redHold = null;
          if (movement !== 'right' && hold.redAtLeave) {
            this.mark('red_light', 'Stopped on red, then drove through before it turned green.');
            return;
          }
        }
        const planned = plan && plan.intersection === I ? plan : undefined;
        if (planned) {
          if (movement !== planned.movement) {
            const wanted = planned.movement === 'straight' ? 'going straight' : `turning ${planned.movement}`;
            this.mark('missed_direction', `Went ${movement === 'straight' ? 'straight' : movement} instead of ${wanted}.`);
            if (lane.kind === 'lane') this.replan(lane, Math.max(0, alongEdge(lane, st.x, st.y)));
            this.maxOutward = 0;
            this.prevLane = { lane, signal: ego.signal, signalHeld };
            return;
          }
          if (this.maxOutward > ex.wideTurnM) this.mark('wide_turn', `Swung ${this.maxOutward.toFixed(1)} m wide on the ${movement} turn.`);
          this.exitCheck = { lane: planned.exit, s: this.routeS };
          this.lastExitS = this.routeS;
          this.advanceStep();
        }
      }
      this.maxOutward = 0;
    }
    if (this.redHold && !inBox && lane === undefined) this.redHold.redAtLeave = signalState(city, this.redHold.I, this.redHold.arm, t, w.signalShift) === 'red';
    if (lane) this.prevLane = { lane, signal: ego.signal, signalHeld };
    if (this.exitCheck && this.routeS > this.exitCheck.s + 9) {
      const want = this.exitCheck.lane;
      const got = laneAt(city, ego.cx, ego.cy);
      if (got?.kind === 'lane' && got.segment === want.segment && got.dir === want.dir && got.laneIndex !== want.laneIndex) {
        this.mark('wide_turn', 'Finished the turn in the wrong lane.');
      }
      this.exitCheck = null;
    }

    // --- Lane changes, including pulling away from and in to the curb ------
    const change = this.trackLane(lane);
    if (change) {
      const { from, to } = change;
      const side: 'left' | 'right' = to > from ? 'right' : 'left';
      const n = lane!.laneCount!;
      this.laneChanges++;
      this.lastLaneChangeT = t;
      const checked = t - this.observed[side] <= ex.mirrorWindowS;
      if (checked) this.laneChangesChecked++;
      const what = from === n ? 'Pulled away from the curb' : to === n ? 'Pulled in to the curb' : `Changed lanes to the ${side}`;
      if (ego.signal !== side || signalHeld < ex.signalLeadS) this.mark('no_signal', `${what} without signalling.`);
      if (!checked) this.mark('no_mirror_check', `${what} without checking the ${side} side.`);
      const step = this.step;
      if (step?.kind === 'pull_away' && from === n) this.advanceStep();
      else if (step?.kind === 'lane_change' && to === step.to.laneIndex) this.advanceStep();
    }
    const step = this.step;
    if (step?.kind === 'pull_away' && this.routeS > step.s1 + 12) this.advanceStep();
    if (step?.kind === 'lane_change' && this.routeS > step.zone1) {
      this.mark('missed_direction', `Did not change into the ${step.side} lane.`);
      this.advanceStep();
    }

    // --- Lane position -----------------------------------------------------
    if (lane && !this.positionExempt()) {
      if (lane.kind === 'shoulder') {
        this.shoulderT = mph > 3 ? this.shoulderT + DT : 0;
        if (this.shoulderT > 2 && !this.laneEpisode) {
          this.mark('lane_position', 'Drove in the parking lane.');
          this.laneEpisode = true;
        }
      } else {
        this.shoulderT = 0;
        const lat = lateralInLane(lane, ego.cx, ego.cy);
        const allowed = lane.halfWidth - ego.spec.width / 2 + ex.laneMarginM;
        if (Math.abs(lat) > allowed) {
          this.straddleT += DT;
          this.recoverT = 0;
          if (this.straddleT > ex.laneErrorS && !this.laneEpisode) {
            this.mark('lane_position', 'Straddled a lane line.');
            this.laneEpisode = true;
          }
        } else {
          this.straddleT = 0;
          this.recoverT += DT;
          if (this.recoverT > ex.laneRecoverS) this.laneEpisode = false;
        }
      }
    }

    // --- Pedestrians in crosswalks ----------------------------------------
    if (speed > 0.3) {
      const quad = bodyCorners(ego.spec, st);
      for (const p of w.pedestrians) {
        if (!p.inRoad) continue;
        const cw = city.crosswalks.find((c) => inRect(c.rect, p.x, p.y, 0.6));
        if (!cw || !quadHitsRect(quad, cw.rect)) continue;
        const gap = cw.axis === 'y' ? Math.abs(p.y - ego.cy) : Math.abs(p.x - ego.cx);
        if (gap < ex.pedestrianConflictM + ego.spec.width / 2) {
          this.mark('pedestrian', 'Drove through a crosswalk in front of a pedestrian.');
          return;
        }
      }
    }

    // --- Would the examiner have grabbed the wheel? -------------------------
    if (speed > 1) {
      const vx = st.speed * hx;
      const vy = st.speed * hy;
      // Pedestrians walk straight lines, so a closest-approach prediction is fair for them.
      const onCourse = (dx: number, dy: number, rvx: number, rvy: number, clearance: number, halfLengths: number): boolean => {
        const rv2 = rvx * rvx + rvy * rvy;
        if (rv2 < ex.interventionClosingMps * ex.interventionClosingMps) return false;
        const tCpa = -(dx * rvx + dy * rvy) / rv2;
        if (tCpa <= 0) return false;
        const mx = dx + rvx * tCpa;
        const my = dy + rvy * tCpa;
        if (len(mx, my) > clearance) return false;
        const ttc = tCpa - halfLengths / Math.sqrt(rv2);
        return ttc < ex.interventionTtcS;
      };
      // About to run into the back of someone: closing fast on a car in the car's own path.
      for (const a of w.traffic) {
        const dx = a.x - ego.cx;
        const dy = a.y - ego.cy;
        const along = st.speed >= 0 ? dx * hx + dy * hy : -(dx * hx + dy * hy);
        const across = Math.abs(dx * hy - dy * hx);
        if (along <= 0 || along > 25 || across > (ego.spec.width + a.width) / 2 + 0.3) continue;
        const otherAlong = a.v * (dcos(a.heading) * hx + dsin(a.heading) * hy) * (st.speed >= 0 ? 1 : -1);
        const closing = speed - otherAlong;
        const gap = along - (ego.spec.length + a.length) / 2;
        if (closing > ex.interventionClosingMps && gap / closing < ex.interventionTtcS) {
          this.mark('intervention', `The examiner had to brake to avoid hitting a car ${Math.max(0, gap).toFixed(1)} m ahead.`);
          return;
        }
      }
      for (const p of w.pedestrians) {
        if (!p.inRoad) continue;
        const dx = p.x - ego.cx;
        const dy = p.y - ego.cy;
        if (dx * dx + dy * dy > 400) continue;
        if (onCourse(dx, dy, -vx, -vy, ego.spec.width / 2 + 0.6, ego.spec.length / 2)) {
          this.mark('intervention', `The examiner had to brake for a pedestrian ${len(dx, dy).toFixed(0)} m away.`);
          return;
        }
      }
    }
    for (const a of w.traffic) {
      if (a.leaderId !== 'ego' || a.accel >= -ex.hardBrakeMps2 || a.v < 2) continue;
      const crossing = Math.abs(wrapAngle(st.heading - a.heading)) > 0.45;
      if (crossing || t - this.lastLaneChangeT < 4) {
        this.mark('intervention', 'Another driver had to brake hard to avoid the test car.');
        return;
      }
    }

    // --- Pulling over, backing up -----------------------------------------
    this.stoppedT = speed < 0.05 ? this.stoppedT + DT : 0;
    const cur = this.step;
    if (cur?.kind === 'pull_over' && !this.pulledOver) {
      if (this.stoppedT > 1 && this.routeS > cur.ramp0) {
        this.pulledOver = true;
        if (this.routeS > cur.stopS + 12) this.mark('missed_direction', 'Drove past the place to pull over.');
        const lat = Math.abs(lateralInLane(cur.shoulder, ego.cx, ego.cy));
        if (lat > ex.pullOverLateralM) this.mark('lane_position', `Stopped ${lat.toFixed(1)} m from the middle of the curb lane.`);
        this.advanceStep();
      } else if (this.routeS > cur.stopS + 24) {
        this.pulledOver = true;
        this.mark('missed_direction', 'Did not pull over.');
        this.advanceStep();
      }
    }
    if (cur?.kind === 'back_up' && this.backing) {
      const b = this.backing;
      const sh = this.route.finalShoulder;
      const backed = b.startAlong - alongEdge(sh, st.x, st.y);
      if (st.speed < 0) {
        const lat = Math.abs(lateralInLane(sh, ego.cx, ego.cy));
        if (lat > ex.backupLateralM && !b.drift) {
          b.drift = true;
          this.mark('lane_position', 'Drifted away from the curb while backing.');
        }
      }
      if (!b.told && backed >= ex.backupStopM) {
        b.told = true;
        this.say('Stop.');
      }
      if (backed > ex.backupMaxM && !b.over) {
        b.over = true;
        this.mark('missed_direction', 'Kept backing after being told to stop.');
      }
      if (b.told && speed < 0.05) {
        b.still += DT;
        if (b.still > 0.5) this.advanceStep();
      } else b.still = 0;
    }

    this.issueDue();
  }

  private slowExempt(lane: Edge | undefined, inBox: Intersection | undefined): boolean {
    if (inBox || !lane) return true;
    const w = this.world;
    const ego = w.ego;
    const s = this.routeS;
    if (s - this.lastExitS < ex.underExemptAfterM) return true;
    for (const step of this.route.steps.slice(this.stepIndex)) {
      if (step.kind === 'pull_away' || step.kind === 'back_up' || step.kind === 'end') return true;
      if (step.kind === 'lane_change' && s >= step.zone0) return true;
      if (step.kind === 'pull_over' && s >= step.ramp0 - 45) return true;
      if (step.kind === 'intersection') {
        const controlled = step.intersection.control === 'signal' || step.intersection.stopArms.includes(step.lane.approach!.arm);
        if ((controlled || step.movement !== 'straight') && step.approachS - s < ex.underExemptAheadM) return true;
        break;
      }
    }
    const hx = dcos(ego.state.heading);
    const hy = dsin(ego.state.heading);
    for (const a of w.traffic) {
      const dx = a.x - ego.cx;
      const dy = a.y - ego.cy;
      const along = dx * hx + dy * hy;
      if (along > 0 && along < ex.underLeaderM && Math.abs(dx * hy - dy * hx) < 2.6) return true;
    }
    for (const p of w.pedestrians) {
      if (p.mode !== 'crossing' || !p.pending) continue;
      const dx = p.x - ego.cx;
      const dy = p.y - ego.cy;
      if (dx * hx + dy * hy > -2 && len(dx, dy) < 50) return true;
    }
    return false;
  }

  private positionExempt(): boolean {
    const step = this.step;
    if (!step || step.kind === 'pull_away' || step.kind === 'back_up' || step.kind === 'end') return true;
    const s = this.routeS;
    if (s - this.lastExitS < 10) return true;
    for (const st of this.route.steps.slice(this.stepIndex)) {
      if (st.kind === 'lane_change' && s >= st.ramp0 - 15 && s <= st.zone1) return true;
      if (st.kind === 'pull_over' && s >= st.ramp0 - 8) return true;
      if (st.kind === 'intersection') break;
    }
    return false;
  }

  /**
   * Lane index across the segment (the curb lane counts as one past the last
   * travel lane), with 0.4 m of hysteresis so riding a line does not register a
   * change every step. Returns the change, if one just completed.
   */
  private trackLane(lane: Edge | undefined): { from: number; to: number } | null {
    if (!lane?.street) return null;
    const key = `${lane.segment}:${lane.dir}`;
    const raw = lane.kind === 'shoulder' ? lane.laneCount! : lane.laneIndex!;
    if (key !== this.laneKey) {
      this.laneKey = key;
      this.laneIdx = raw;
      return null;
    }
    if (raw === this.laneIdx) return null;
    const st = lane.street;
    const w = st.section.laneWidth;
    const ego = this.world.ego;
    const off = Math.abs(st.axis === 'x' ? ego.cy - st.at : ego.cx - st.at);
    const h = 0.4;
    const deepEnough = raw > this.laneIdx ? off >= raw * w + h : off <= (raw + 1) * w - h;
    if (!deepEnough) return null;
    const from = this.laneIdx;
    this.laneIdx = raw;
    return { from, to: raw };
  }
}

/** Arc length of a point along a straight edge's direction of travel. */
export function alongEdge(edge: Edge, x: number, y: number): number {
  const d = VEC[edge.dir!];
  const a = startPoint(edge.path);
  return (x - a[0]) * d[0] + (y - a[1]) * d[1];
}

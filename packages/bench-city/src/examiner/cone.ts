/**
 * Judge for the cone course, scored the way DrivingBench scored theirs:
 * progress is the furthest point along the centreline the car's centre reached
 * while within the published band of it, as a share of the centreline up to
 * the finish zone. Leaving the band or hitting an island, parked car or wall
 * ends the attempt (the operator would brake). Clipping a cone is counted, not
 * fatal. Stopping inside the blue box finishes the course.
 */
import { DT } from '@roadtest/sim';
import type { ConeCourse } from '../courses/cone';
import { CONE_COURSE } from '../courses/cone';
import { inPolygon, project } from '../geom';
import type { BenchWorld } from '../world';
import type { ExaminerEvent, Status, View } from './license';

export interface ConeResult {
  status: Status;
  reason: string | null;
  progress: number;
  progressM: number;
  finished: boolean;
  coneHits: number;
  collisions: number;
  timeS: number;
}

export class ConeJudge {
  readonly events: ExaminerEvent[] = [];
  status: Status = 'in_progress';
  reason: string | null = null;
  progressM = 0;
  coneHits = 0;
  collisions = 0;
  finished = false;
  private pending: string[] = [];
  private still = 0;
  private readonly hit = new Set<string>();

  constructor(
    readonly world: BenchWorld,
    readonly course: ConeCourse,
  ) {}

  get ended(): boolean {
    return this.status !== 'in_progress';
  }

  noteObserve(_view: View): void {}

  takeMessages(): string[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  hasMessages(): boolean {
    return this.pending.length > 0;
  }

  finish(status: Status, reason: string | null): void {
    if (this.ended) return;
    this.status = status;
    this.reason = reason;
    const w = this.world;
    this.events.push({ t: w.t, step: w.step, kind: 'end', text: status === 'passed' ? 'Finished the course.' : `Ended: ${reason}.` });
    this.pending.push(status === 'passed' ? 'You stopped inside the finish box. The course is complete.' : `The attempt is over: ${reason}.`);
  }

  result(): ConeResult {
    return {
      status: this.status,
      reason: this.reason,
      progress: this.finished ? 1 : Math.min(1, this.progressM / this.course.finishS),
      progressM: this.progressM,
      finished: this.finished,
      coneHits: this.coneHits,
      collisions: this.collisions,
      timeS: this.world.t,
    };
  }

  update(): void {
    if (this.ended) return;
    const w = this.world;
    const ego = w.ego;
    for (const c of w.egoContacts) {
      if (c.kind === 'cone') {
        if (this.hit.has(c.id)) continue;
        this.hit.add(c.id);
        this.coneHits++;
        this.collisions++;
        this.events.push({ t: w.t, step: w.step, kind: 'mark', text: 'Clipped a cone.', critical: false });
      } else {
        this.collisions++;
        const what = c.kind === 'island' ? 'hit an island' : c.kind === 'parked' ? 'hit a parked car' : 'hit the wall';
        this.events.push({ t: w.t, step: w.step, kind: 'mark', text: `${what[0]!.toUpperCase()}${what.slice(1)}.`, critical: true });
        this.finish('failed', what);
        return;
      }
    }
    const c = this.course;
    const p = project(c.centreline, ego.cx, ego.cy, this.progressM - 6, this.progressM + 20);
    if (p.dist > c.band) {
      this.events.push({ t: w.t, step: w.step, kind: 'mark', text: `Left the course, ${p.dist.toFixed(1)} m from its middle.`, critical: true });
      this.finish('failed', 'left the course');
      return;
    }
    this.progressM = Math.max(this.progressM, Math.min(p.s, c.finishS));
    const inside = inPolygon(c.finish.corners.map(([x, y]) => ({ x, y })), ego.cx, ego.cy);
    if (inside) this.progressM = c.finishS;
    this.still = inside && Math.abs(ego.state.speed) < 0.05 ? this.still + DT : 0;
    if (this.still >= CONE_COURSE.stillToFinishS) {
      this.finished = true;
      this.finish('passed', null);
      return;
    }
    if (w.t >= CONE_COURSE.timeLimitS) this.finish('failed', 'ran out of time');
  }
}

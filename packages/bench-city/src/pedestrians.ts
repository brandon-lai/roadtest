/**
 * Pedestrians. Ambient walkers circle the sidewalks of a block and never step
 * into the road. Crossers wait at a curb until the course triggers them (from
 * the test car's position, so every model meets them at the same moment), then
 * walk the crosswalk at a steady pace and carry on along the far sidewalk.
 */
import { type BodyRef, PI, type StateHasher, wrapAngle } from '@roadtest/sim';
import { poseAt, type Polyline } from './geom';

export type PedMode = 'loop' | 'crossing';

export class PedestrianAgent {
  body?: BodyRef;
  x = 0;
  y = 0;
  heading = 0;
  s: number;
  state: 'walking' | 'waiting' | 'crossing' | 'done';
  /** Animation phase, advanced only while moving. */
  stride = 0;
  private readonly pose = { x: 0, y: 0, heading: 0 };

  constructor(
    readonly id: string,
    readonly color: string,
    readonly path: Polyline,
    readonly speed: number,
    readonly mode: PedMode,
    /** Loop walkers: +1 or -1. */
    readonly direction: 1 | -1 = 1,
    /** Crossers: the stretch of path that is in the road. */
    readonly roadSpan: readonly [number, number] = [0, 0],
    start = 0,
  ) {
    this.s = start;
    this.state = mode === 'loop' ? 'walking' : 'waiting';
    this.place();
  }

  get inRoad(): boolean {
    return this.mode === 'crossing' && this.s >= this.roadSpan[0] - 0.4 && this.s <= this.roadSpan[1] + 0.4 && this.state !== 'done';
  }

  /** Has this crosser not yet finished crossing? */
  get pending(): boolean {
    return this.mode === 'crossing' && this.s < this.roadSpan[1];
  }

  begin(): void {
    if (this.state === 'waiting') this.state = 'crossing';
  }

  update(dt: number): void {
    if (this.state === 'walking') {
      this.s += this.direction * this.speed * dt;
      const L = this.path.length;
      if (this.s >= L) this.s -= L;
      if (this.s < 0) this.s += L;
      this.stride += this.speed * dt;
    } else if (this.state === 'crossing') {
      this.s += this.speed * dt;
      this.stride += this.speed * dt;
      if (this.s >= this.path.length) {
        this.s = this.path.length;
        this.state = 'done';
      }
    }
    this.place();
  }

  private place(): void {
    poseAt(this.path, this.s, this.pose);
    this.x = this.pose.x;
    this.y = this.pose.y;
    this.heading = this.mode === 'loop' && this.direction < 0 ? wrapAngle(this.pose.heading + PI) : this.pose.heading;
  }

  hashInto(h: StateHasher): void {
    h.f64(this.s).str(this.state);
  }
}

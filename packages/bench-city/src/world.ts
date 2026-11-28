/**
 * The benchmark's world: the test car, scripted traffic, pedestrians, parked
 * cars and cones on top of the city and Rapier. It advances only through
 * `step()`, one fixed step at a time, and everything in it is a function of
 * the seed and the inputs the session feeds the test car.
 */
import traffic from '@roadtest/config/traffic.json';
import { type BodyRef, type Contact, DT, loadPhysics, PhysicsWorld, Rng, StateHasher, STEP_HZ, type Tag } from '@roadtest/sim';
import { bodyCentre, type CarInput, type CarSpec, type CarState, createCarState, stepCar } from '@roadtest/vehicles';
import { type City, type Edge } from './city';
import { type Pt } from './geom';
import { PedestrianAgent } from './pedestrians';
import { TrafficAgent } from './traffic';

export type Signal = 'left' | 'right' | 'off';

export interface Ego {
  spec: CarSpec;
  state: CarState;
  input: CarInput;
  signal: Signal;
  body: BodyRef;
  /** Body centre and heading, refreshed every step. */
  cx: number;
  cy: number;
}

export interface Parked {
  id: string;
  x: number;
  y: number;
  heading: number;
  length: number;
  width: number;
  height: number;
  kind: string;
  color: string;
}

export interface Cone {
  id: string;
  ref: BodyRef;
  color: string;
  tall: boolean;
}

export interface Obstacle {
  id: string;
  /** For the renderer: 'island', 'post', 'wall', 'building'. */
  kind: string;
  points: Pt[];
  height: number;
}

/** A vehicle as other road users see it: body centre, heading and speed. */
export interface VehicleView {
  id: string;
  x: number;
  y: number;
  heading: number;
  speed: number;
  length: number;
  width: number;
}

export interface WorldSetup {
  seed: number;
  city?: City;
  egoStart: { x: number; y: number; heading: number };
  egoSpec: CarSpec;
  /** Extra seconds added to every signal's phase for this variant. */
  signalShift?: number;
}

export class BenchWorld {
  step = 0;
  readonly physics: PhysicsWorld;
  readonly rng: Rng;
  readonly trafficRng: Rng;
  readonly pedRng: Rng;
  readonly sceneryRng: Rng;
  readonly city?: City;
  readonly signalShift: number;
  readonly ego: Ego;
  readonly traffic: TrafficAgent[] = [];
  readonly pedestrians: PedestrianAgent[] = [];
  readonly parked: Parked[] = [];
  readonly cones: Cone[] = [];
  readonly obstacles: Obstacle[] = [];
  /** Ego contacts that began on the last step. */
  egoContacts: Tag[] = [];
  /** Per intersection: the time the test car came to rest at one of its stop lines. */
  readonly egoStopArrival = new Map<string, number>();

  private constructor(
    physics: PhysicsWorld,
    setup: WorldSetup,
  ) {
    this.physics = physics;
    this.rng = new Rng(setup.seed);
    this.trafficRng = this.rng.fork('traffic');
    this.pedRng = this.rng.fork('pedestrians');
    this.sceneryRng = this.rng.fork('scenery');
    this.city = setup.city;
    this.signalShift = setup.signalShift ?? 0;
    const state = createCarState(setup.egoStart.x, setup.egoStart.y, setup.egoStart.heading);
    const c = bodyCentre(setup.egoSpec, state);
    const body = physics.addKinematicBox(c.x, c.y, state.heading, setup.egoSpec.length / 2, setup.egoSpec.width / 2, { kind: 'ego', id: 'ego' }, true);
    this.ego = {
      spec: setup.egoSpec,
      state,
      input: { kind: 'target', targetSpeed: 0, targetSteer: 0, braking: 'normal' },
      signal: 'off',
      body,
      cx: c.x,
      cy: c.y,
    };
  }

  static async create(setup: WorldSetup): Promise<BenchWorld> {
    const R = await loadPhysics();
    const physics = new PhysicsWorld(R, DT);
    const world = new BenchWorld(physics, setup);
    if (setup.city) world.addCityColliders(setup.city);
    return world;
  }

  get t(): number {
    return this.step / STEP_HZ;
  }

  private addCityColliders(city: City): void {
    for (const b of city.blocks) this.physics.addFixedPolyline(b.curb, true, { kind: 'curb', id: b.id });
    this.physics.addFixedPolyline(city.outer.curb, true, { kind: 'curb', id: 'outer' });
  }

  addParked(p: Parked): void {
    this.parked.push(p);
    this.physics.addFixedBox(p.x, p.y, p.heading, p.length / 2, p.width / 2, { kind: 'parked', id: p.id });
  }

  addCone(id: string, x: number, y: number, color: string, tall: boolean): void {
    const r = tall ? 0.2 : 0.16;
    const ref = this.physics.addDynamicBall(x, y, r, tall ? 60 : 30, 5, { kind: 'cone', id });
    this.cones.push({ id, ref, color, tall });
  }

  addObstacle(o: Obstacle, closed = true): void {
    this.obstacles.push(o);
    this.physics.addFixedPolyline(o.points, closed, { kind: o.kind, id: o.id });
  }

  addTraffic(agent: TrafficAgent): void {
    agent.body = this.physics.addKinematicBox(agent.x, agent.y, agent.heading, agent.length / 2, agent.width / 2, { kind: 'car', id: agent.id });
    this.traffic.push(agent);
  }

  addPedestrian(p: PedestrianAgent): void {
    p.body = this.physics.addKinematicBall(p.x, p.y, traffic.pedestrianRadius, { kind: 'pedestrian', id: p.id });
    this.pedestrians.push(p);
  }

  egoView(): VehicleView {
    return {
      id: 'ego',
      x: this.ego.cx,
      y: this.ego.cy,
      heading: this.ego.state.heading,
      speed: this.ego.state.speed,
      length: this.ego.spec.length,
      width: this.ego.spec.width,
    };
  }

  /** Every moving vehicle, test car first. */
  vehicles(): VehicleView[] {
    const out: VehicleView[] = [this.egoView()];
    for (const a of this.traffic) out.push({ id: a.id, x: a.x, y: a.y, heading: a.heading, speed: a.v, length: a.length, width: a.width });
    return out;
  }

  /** Advance one fixed step. */
  advance(): Contact[] {
    const e = this.ego;
    stepCar(e.spec, e.state, e.input, DT);
    const c = bodyCentre(e.spec, e.state);
    e.cx = c.x;
    e.cy = c.y;
    this.physics.setPose(e.body, c.x, c.y, e.state.heading);

    if (this.city) {
      const accels = this.traffic.map((a) => a.computeAccel(this));
      this.traffic.forEach((a, i) => {
        a.integrate(this, accels[i]!);
        this.physics.setPose(a.body!, a.x, a.y, a.heading);
      });
    }
    for (const p of this.pedestrians) {
      p.update(DT);
      this.physics.setPose(p.body!, p.x, p.y, 0);
    }

    const contacts = this.physics.step();
    this.egoContacts = [];
    for (const k of contacts) {
      if (!k.started) continue;
      if (k.a.kind === 'ego') this.egoContacts.push(k.b);
      else if (k.b.kind === 'ego') this.egoContacts.push(k.a);
    }
    this.step++;
    return contacts;
  }

  hash(): string {
    const h = new StateHasher();
    h.u32(this.step);
    const s = this.ego.state;
    h.f64(s.x).f64(s.y).f64(s.heading).f64(s.speed).f64(s.steer).f64(s.odometer).str(this.ego.signal);
    for (const a of this.traffic) a.hashInto(h);
    for (const p of this.pedestrians) p.hashInto(h);
    this.physics.hashInto(h);
    for (const r of [this.rng, this.trafficRng, this.pedRng]) for (const v of r.state()) h.u32(v);
    return h.digest();
  }

  free(): void {
    this.physics.free();
  }
}

export function laneOf(world: BenchWorld, id: string): Edge {
  const e = world.city?.edges.get(id);
  if (!e) throw new Error(`Unknown edge ${id}`);
  return e;
}

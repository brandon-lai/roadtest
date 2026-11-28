/**
 * Rapier 2D, wrapped for a fixed-step, deterministic world.
 *
 * The deterministic build of Rapier guarantees identical results on every
 * platform given identical inputs in identical order, so bodies are created in
 * a fixed order and the world advances only through `step()`.
 *
 * Vehicles and pedestrians are kinematic: their motion comes from product code
 * (a bicycle model, a lane follower) and Rapier supplies contacts. Cones are
 * dynamic, so a car that clips one knocks it over. Curbs, walls and parked cars
 * are fixed.
 */
import RAPIER from '@dimforge/rapier2d-deterministic-compat';
import { StateHasher } from './hash';

export type Rapier = typeof RAPIER;

let loading: Promise<Rapier> | null = null;

/** Rapier ships as WASM; load it once per process or page. */
export function loadPhysics(): Promise<Rapier> {
  loading ??= RAPIER.init().then(() => RAPIER);
  return loading;
}

export interface Tag {
  /** What the collider is: 'ego', 'car', 'pedestrian', 'curb', 'cone', ... */
  kind: string;
  id: string;
}

export interface Contact {
  a: Tag;
  b: Tag;
  started: boolean;
}

export interface BodyRef {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  tag: Tag;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  private readonly queue: RAPIER.EventQueue;
  private readonly tags = new Map<number, Tag>();
  private readonly dynamic: BodyRef[] = [];

  constructor(
    readonly R: Rapier,
    readonly dt: number,
  ) {
    this.world = new R.World({ x: 0, y: 0 });
    this.world.timestep = dt;
    this.queue = new R.EventQueue(true);
  }

  private register(collider: RAPIER.Collider, tag: Tag): void {
    this.tags.set(collider.handle, tag);
  }

  /** A fixed chain of segments: curbs, walls. Closed chains repeat the first point. */
  addFixedPolyline(points: ReadonlyArray<readonly [number, number]>, closed: boolean, tag: Tag): void {
    const pts = closed ? [...points, points[0]!] : [...points];
    const verts = new Float32Array(pts.length * 2);
    pts.forEach(([x, y], i) => {
      verts[i * 2] = x;
      verts[i * 2 + 1] = y;
    });
    const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed());
    const collider = this.world.createCollider(this.R.ColliderDesc.polyline(verts), body);
    this.register(collider, tag);
  }

  addFixedBox(x: number, y: number, angle: number, hx: number, hy: number, tag: Tag): BodyRef {
    const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed().setTranslation(x, y).setRotation(angle));
    const collider = this.world.createCollider(this.R.ColliderDesc.cuboid(hx, hy), body);
    this.register(collider, tag);
    return { body, collider, tag };
  }

  addFixedBall(x: number, y: number, r: number, tag: Tag): BodyRef {
    const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed().setTranslation(x, y));
    const collider = this.world.createCollider(this.R.ColliderDesc.ball(r), body);
    this.register(collider, tag);
    return { body, collider, tag };
  }

  /**
   * A kinematic box moved by `setPose`. `watch` turns on contact events against
   * every body type, including fixed and other kinematic bodies.
   */
  addKinematicBox(x: number, y: number, angle: number, hx: number, hy: number, tag: Tag, watch = false): BodyRef {
    const body = this.world.createRigidBody(
      this.R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y).setRotation(angle),
    );
    let desc = this.R.ColliderDesc.cuboid(hx, hy);
    if (watch) {
      desc = desc
        .setActiveEvents(this.R.ActiveEvents.COLLISION_EVENTS)
        .setActiveCollisionTypes(this.R.ActiveCollisionTypes.ALL);
    }
    const collider = this.world.createCollider(desc, body);
    this.register(collider, tag);
    return { body, collider, tag };
  }

  addKinematicBall(x: number, y: number, r: number, tag: Tag): BodyRef {
    const body = this.world.createRigidBody(this.R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y));
    const collider = this.world.createCollider(this.R.ColliderDesc.ball(r), body);
    this.register(collider, tag);
    return { body, collider, tag };
  }

  /** A loose object on the ground. Damping stands in for friction in top-down 2D. */
  addDynamicBall(x: number, y: number, r: number, density: number, damping: number, tag: Tag): BodyRef {
    const body = this.world.createRigidBody(
      this.R.RigidBodyDesc.dynamic().setTranslation(x, y).setLinearDamping(damping).setAngularDamping(damping),
    );
    const collider = this.world.createCollider(this.R.ColliderDesc.ball(r).setDensity(density), body);
    this.register(collider, tag);
    const ref = { body, collider, tag };
    this.dynamic.push(ref);
    return ref;
  }

  setPose(ref: BodyRef, x: number, y: number, angle: number): void {
    ref.body.setNextKinematicTranslation({ x, y });
    ref.body.setNextKinematicRotation(angle);
  }

  remove(ref: BodyRef): void {
    this.tags.delete(ref.collider.handle);
    this.world.removeRigidBody(ref.body);
  }

  /** Advance one fixed step and return the contacts that began or ended. */
  step(): Contact[] {
    this.world.step(this.queue);
    const out: Contact[] = [];
    this.queue.drainCollisionEvents((h1, h2, started) => {
      const a = this.tags.get(h1);
      const b = this.tags.get(h2);
      if (a && b) out.push({ a, b, started });
    });
    return out;
  }

  pose(ref: BodyRef): { x: number; y: number; angle: number } {
    const t = ref.body.translation();
    return { x: t.x, y: t.y, angle: ref.body.rotation() };
  }

  /** Dynamic bodies are the only Rapier-owned state; everything else is product state. */
  hashInto(h: StateHasher): void {
    for (const ref of this.dynamic) {
      const t = ref.body.translation();
      h.f64(t.x).f64(t.y).f64(ref.body.rotation());
    }
  }

  dynamicBodies(): readonly BodyRef[] {
    return this.dynamic;
  }

  free(): void {
    this.queue.free();
    this.world.free();
  }
}

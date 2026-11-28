/**
 * Builds the three.js scene for a session's world and keeps it in step with
 * the simulation. The same scene serves the driver's camera (what a model
 * sees) and the chase camera (what viewers see).
 */
import renderConfig from '@roadtest/config/render.json';
import { ChaseCamera, DriverRig, LAYER_EXTERIOR, LAYER_INTERIOR, paletteColor } from '@roadtest/render';
import { Rng } from '@roadtest/sim';
import { TEST_CAR } from '@roadtest/vehicles';
import { buildCarMesh, buildInteriorMesh, type CarKind, type CarLook, flat } from '@roadtest/vehicles/mesh';
import * as THREE from 'three';
import { TessellateModifier } from 'three/examples/jsm/modifiers/TessellateModifier.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type City, type Dir, type Intersection, OPPOSITE, RIGHT_OF, signalState, startPoint, VEC } from '../city';
import type { ConeCourse } from '../courses/cone';
import { CONE_COURSE } from '../courses/cone';
import { type Pt, roundedRect } from '../geom';
import type { BenchWorld } from '../world';

const C = (name: string) => paletteColor(name);
const PI = Math.PI;

export interface SceneCar {
  id: string;
  kind: string;
  color: string;
  length: number;
  width: number;
  height: number;
  /** Body centre. */
  x: number;
  y: number;
  heading: number;
}

export interface ScenePed {
  id: string;
  color: string;
  x: number;
  y: number;
  heading: number;
  stride: number;
}

export interface SceneFrame {
  t: number;
  /** Rear-axle pose of the test car. */
  ego: { x: number; y: number; heading: number; cx: number; cy: number; signal: string; speed: number };
  cars: SceneCar[];
  peds: ScenePed[];
  cones: Array<{ x: number; y: number; angle: number }>;
}

/** Snapshot the parts of a world the renderer needs. */
export function frameOf(world: BenchWorld): SceneFrame {
  const e = world.ego;
  return {
    t: world.t,
    ego: { x: e.state.x, y: e.state.y, heading: e.state.heading, cx: e.cx, cy: e.cy, signal: e.signal, speed: e.state.speed },
    cars: world.traffic.map((a) => ({ id: a.id, kind: a.kind, color: a.color, length: a.length, width: a.width, height: a.height, x: a.x, y: a.y, heading: a.heading })),
    peds: world.pedestrians.map((p) => ({ id: p.id, color: p.color, x: p.x, y: p.y, heading: p.heading, stride: p.stride })),
    cones: world.cones.map((c) => {
      const t = c.ref.body.translation();
      return { x: t.x, y: t.y, angle: c.ref.body.rotation() };
    }),
  };
}

export function carLook(kind: string, color: string, length: number, width: number, height: number): CarLook {
  return {
    kind: (kind as CarKind) ?? 'sedan',
    length,
    width,
    height,
    rearOverhang: length * 0.2,
    wheelbase: length * 0.59,
    body: C(color),
    bodyDark: C(`${color}Dark`),
    glass: C('glass'),
    tyre: C('tyre'),
    light: C('paint'),
    tail: C('lampRed'),
  };
}

export const EGO_LOOK: CarLook = {
  kind: 'test',
  length: TEST_CAR.length,
  width: TEST_CAR.width,
  height: TEST_CAR.height,
  rearOverhang: TEST_CAR.rearOverhang,
  wheelbase: TEST_CAR.wheelbase,
  body: C('egoBody'),
  bodyDark: C('egoDark'),
  glass: C('glass'),
  tyre: C('tyre'),
  light: C('paint'),
  tail: C('lampRed'),
  stripe: C('egoStripe'),
  dash: C('dash'),
  dashTop: C('dashTop'),
};

const TESSELLATE = new TessellateModifier(5, 8);

/** Lay a polygon (sim coordinates) on the ground as a slab of the given height. */
function slab(points: readonly Pt[], height: number, color: THREE.Color, holes: Pt[][] = [], base = 0): THREE.Mesh {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  // Small triangles only: SwiftShader (the batch renderer) loses depth precision on huge triangles
  // clipped by the near plane, and a sidewalk sliver would draw through the car's own hood.
  const geo = TESSELLATE.modify(new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false }));
  const m = new THREE.Mesh(geo, flat(color));
  m.rotation.x = -PI / 2;
  m.position.y = base;
  return m;
}

function boxGeo(w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  return g;
}

/** Collects geometry by colour and merges it into one mesh per colour. */
class Batch {
  private readonly parts = new Map<string, THREE.BufferGeometry[]>();
  add(color: string, g: THREE.BufferGeometry): void {
    const list = this.parts.get(color);
    const ng = g.index ? g.toNonIndexed() : g;
    if (list) list.push(ng);
    else this.parts.set(color, [ng]);
  }
  /** A flat marking on the ground, from a to b, `w` wide. */
  stripe(color: string, a: Pt, b: Pt, w: number, y = 0.03): void {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 1e-3) return;
    const g = new THREE.PlaneGeometry(L, w, Math.max(1, Math.ceil(L / 4)), 1);
    g.rotateX(-PI / 2);
    g.rotateY(Math.atan2(dy, dx));
    g.translate((a[0] + b[0]) / 2, y, -(a[1] + b[1]) / 2);
    this.add(color, g);
  }
  build(group: THREE.Group): void {
    for (const [color, geos] of this.parts) {
      const merged = mergeGeometries(geos, false);
      if (merged) group.add(new THREE.Mesh(merged, flat(C(color))));
    }
  }
}

interface SignalHead {
  I: Intersection;
  arm: Dir;
  lamps: [THREE.Mesh, THREE.Mesh, THREE.Mesh];
  state: string;
}

export class BenchScene {
  readonly scene = new THREE.Scene();
  readonly rig = new DriverRig(TEST_CAR);
  readonly chase = new ChaseCamera();
  private readonly ego = new THREE.Group();
  private readonly cars = new Map<string, THREE.Group>();
  private readonly peds = new Map<string, THREE.Group>();
  private readonly cones: THREE.Group[] = [];
  private readonly heads: SignalHead[] = [];
  private readonly lampMats = {
    red: [flat(C('lampOff')), flat(C('lampRed'))],
    yellow: [flat(C('lampOff')), flat(C('lampYellow'))],
    green: [flat(C('lampOff')), flat(C('lampGreen'))],
  };
  private readonly indicator: THREE.Mesh[] = [];

  constructor(
    readonly world: BenchWorld,
    readonly cone?: ConeCourse,
  ) {
    const s = this.scene;
    s.background = C('sky');
    s.fog = new THREE.Fog(C('skyHaze'), renderConfig.fog.near, renderConfig.fog.far);
    s.add(new THREE.HemisphereLight(0xdfefff, 0x6d7a4f, 1.55));
    const sun = new THREE.DirectionalLight(0xffffff, 1.9);
    sun.position.set(-60, 120, 40);
    s.add(sun);
    s.add(sun.target);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400, 60, 60), flat(C('grass')));
    ground.rotation.x = -PI / 2;
    // Well below the road: a 2.4 km plane a few centimetres under the asphalt wins the depth test at a distance.
    ground.position.y = -0.5;
    s.add(ground);

    if (world.city) this.buildCity(world.city);
    if (cone) this.buildLot();

    for (const p of world.parked) {
      const m = buildCarMesh(carLook(p.kind, p.color, p.length, p.width, p.height));
      const look = carLook(p.kind, p.color, p.length, p.width, p.height);
      const off = look.length / 2 - look.rearOverhang;
      m.position.set(p.x - Math.cos(p.heading) * off, 0, -(p.y - Math.sin(p.heading) * off));
      m.rotation.y = p.heading;
      s.add(m);
      s.add(this.shadow(p.x, p.y, p.heading, p.length, p.width));
    }

    const ext = buildCarMesh(EGO_LOOK);
    ext.traverse((o) => o.layers.set(LAYER_EXTERIOR));
    const int = buildInteriorMesh(EGO_LOOK, { forward: TEST_CAR.driverEye.forward, up: TEST_CAR.driverEye.up });
    int.traverse((o) => o.layers.set(LAYER_INTERIOR));
    this.ego.add(ext, int);
    // Turn-signal lamps, visible from outside.
    for (const side of [-1, 1]) {
      for (const x of [-TEST_CAR.rearOverhang - 0.02, TEST_CAR.length - TEST_CAR.rearOverhang + 0.02]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.2), flat(C('lampOff')));
        lamp.position.set(x, 0.62, side * (TEST_CAR.width / 2 - 0.12));
        lamp.layers.set(LAYER_EXTERIOR);
        lamp.userData.side = side < 0 ? 'left' : 'right';
        this.indicator.push(lamp);
        this.ego.add(lamp);
      }
    }
    const egoShadow = this.shadow(0, 0, 0, TEST_CAR.length, TEST_CAR.width);
    egoShadow.layers.set(LAYER_EXTERIOR);
    egoShadow.userData.ego = true;
    s.add(this.ego);
    s.add(egoShadow);
    this.egoShadow = egoShadow;

    for (const c of world.cones) {
      const g = this.coneMesh(c.color, c.tall);
      this.cones.push(g);
      s.add(g);
    }
    this.apply(frameOf(world), 0);
  }

  private egoShadow: THREE.Mesh;

  private shadow(x: number, y: number, h: number, L: number, W: number): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(L * 1.04, W * 1.1), new THREE.MeshBasicMaterial({ color: C('shadow'), transparent: true, opacity: 0.42, depthWrite: false }));
    m.rotation.x = -PI / 2;
    m.rotation.z = h;
    m.position.set(x, 0.045, -y);
    return m;
  }

  private coneMesh(color: string, tall: boolean): THREE.Group {
    const g = new THREE.Group();
    const h = tall ? 0.7 : 0.3;
    const r = tall ? 0.2 : 0.16;
    const body = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), flat(C(color)));
    body.position.y = h / 2 + 0.03;
    g.add(body);
    const base = new THREE.Mesh(new THREE.BoxGeometry(r * 2.3, 0.05, r * 2.3), flat(C(color)));
    base.position.y = 0.025;
    g.add(base);
    if (tall) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.52, r * 0.62, 0.1, 6), flat(C('signWhite')));
      band.position.y = h * 0.55;
      g.add(band);
    }
    return g;
  }

  private pedMesh(color: string): THREE.Group {
    const g = new THREE.Group();
    const skin = ['skin', 'skinMid', 'skinDeep'][this.peds.size % 3]!;
    const legs = [-1, 1].map((side) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.82, 0.16), flat(C('pants')));
      leg.geometry.translate(0, -0.41, 0);
      leg.position.set(0, 0.84, side * 0.11);
      g.add(leg);
      return leg;
    });
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.62, 0.42), flat(C(color)));
    torso.position.y = 1.15;
    g.add(torso);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), flat(C(skin)));
    head.position.y = 1.6;
    g.add(head);
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, 0.26), flat(C('hair')));
    hair.position.y = 1.74;
    g.add(hair);
    g.userData.legs = legs;
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.6), new THREE.MeshBasicMaterial({ color: C('shadow'), transparent: true, opacity: 0.35, depthWrite: false }));
    shadow.rotation.x = -PI / 2;
    shadow.position.y = 0.045;
    g.add(shadow);
    return g;
  }

  /** Move everything that moves to where the frame says it is. */
  apply(f: SceneFrame, dt: number): void {
    const e = f.ego;
    this.ego.position.set(e.x, 0, -e.y);
    this.ego.rotation.y = e.heading;
    this.egoShadow.position.set(e.cx, 0.045, -e.cy);
    this.egoShadow.rotation.z = e.heading;
    const blink = Math.floor(f.t * 2.6) % 2 === 0;
    for (const lamp of this.indicator) {
      const on = blink && lamp.userData.side === e.signal;
      lamp.material = flat(C(on ? 'lampYellow' : 'lampOff'));
    }
    this.rig.update(e);
    this.chase.update(e.cx, e.cy, e.heading, dt);

    const seen = new Set<string>();
    for (const c of f.cars) {
      seen.add(c.id);
      let m = this.cars.get(c.id);
      if (!m) {
        m = new THREE.Group();
        const look = carLook(c.kind, c.color, c.length, c.width, c.height);
        const body = buildCarMesh(look);
        body.position.x = -(look.length / 2 - look.rearOverhang);
        m.add(body);
        const sh = this.shadow(0, 0, 0, c.length, c.width);
        sh.rotation.z = 0;
        m.add(sh);
        this.cars.set(c.id, m);
        this.scene.add(m);
      }
      m.position.set(c.x, 0, -c.y);
      m.rotation.y = c.heading;
      m.visible = true;
    }
    for (const [id, m] of this.cars) if (!seen.has(id)) m.visible = false;

    for (const p of f.peds) {
      let m = this.peds.get(p.id);
      if (!m) {
        m = this.pedMesh(p.color);
        this.peds.set(p.id, m);
        this.scene.add(m);
      }
      m.position.set(p.x, 0, -p.y);
      m.rotation.y = p.heading;
      const swing = Math.sin(p.stride * 3.2) * 0.45;
      const legs = m.userData.legs as THREE.Mesh[];
      legs[0]!.rotation.z = swing;
      legs[1]!.rotation.z = -swing;
    }

    f.cones.forEach((c, i) => {
      const g = this.cones[i];
      if (!g) return;
      g.position.set(c.x, 0, -c.y);
      g.rotation.y = c.angle;
    });

    const city = this.world.city;
    if (city) {
      for (const h of this.heads) {
        const state = signalState(city, h.I, h.arm, f.t, this.world.signalShift);
        if (state === h.state) continue;
        h.state = state;
        h.lamps[0].material = this.lampMats.red[state === 'red' ? 1 : 0]!;
        h.lamps[1].material = this.lampMats.yellow[state === 'yellow' ? 1 : 0]!;
        h.lamps[2].material = this.lampMats.green[state === 'green' ? 1 : 0]!;
      }
    }
  }

  // --- The town -----------------------------------------------------------

  private buildCity(city: City): void {
    const g = new THREE.Group();
    const rng = new Rng(city.config.seed);
    const o = city.outer.rect;
    // Road surface over the whole town, then blocks of sidewalk on top.
    const road = new THREE.Mesh(new THREE.PlaneGeometry(o.x1 - o.x0, o.y1 - o.y0, Math.ceil((o.x1 - o.x0) / 5), Math.ceil((o.y1 - o.y0) / 5)), flat(C('asphalt')));
    road.rotation.x = -PI / 2;
    road.position.set((o.x0 + o.x1) / 2, 0, -(o.y0 + o.y1) / 2);
    g.add(road);
    const sw = Math.max(...[...city.streets.values()].map((s) => s.section.sidewalk));
    const outerRing = roundedRect(o.x0 - sw, o.y0 - sw, o.x1 + sw, o.y1 + sw, city.config.geometry.cornerRadius + 14, 1.2);
    g.add(slab(outerRing, 0.15, C('concrete'), [[...city.outer.curb].reverse()]));
    for (const b of city.blocks) {
      g.add(slab(b.curb, 0.15, C('concrete')));
      const s = Math.min(...Object.values(b.sides).map((st) => st!.section.sidewalk));
      const r = b.rect;
      const inner = roundedRect(r.x0 + s, r.y0 + s, r.x1 - s, r.y1 - s, 2, 1.2);
      g.add(slab(inner, 0.02, C(b.district === 'business' ? 'concreteLight' : 'grass'), [], 0.15));
    }

    // Markings.
    const paint = new Batch();
    for (const seg of city.segments) {
      const st = seg.street;
      const sec = st.section;
      const r = seg.rect;
      const cw = city.config.geometry.crosswalkWidth;
      const a0 = (st.axis === 'x' ? r.x0 : r.y0) + cw + 0.5;
      const a1 = (st.axis === 'x' ? r.x1 : r.y1) - cw - 0.5;
      const at = (along: number, off: number): Pt => (st.axis === 'x' ? [along, st.at + off] : [st.at + off, along]);
      // Double yellow centre line.
      for (const off of [-0.12, 0.12]) paint.stripe('paintYellow', at(a0, off), at(a1, off), 0.1);
      for (const side of [-1, 1]) {
        // Dashed white between lanes of the same direction.
        for (let k = 1; k < sec.lanes; k++) {
          for (let a = a0 + 2; a < a1 - 3; a += 12) paint.stripe('paint', at(a, side * k * sec.laneWidth), at(Math.min(a + 3, a1), side * k * sec.laneWidth), 0.12);
        }
        // Solid edge line where a parking lane begins.
        if (sec.shoulder > 0) paint.stripe('paint', at(a0, side * sec.lanes * sec.laneWidth), at(a1, side * sec.lanes * sec.laneWidth), 0.12);
      }
    }
    for (const line of city.stopLines) {
      if (line.kind === 'yield-free') continue;
      paint.stripe('paint', line.a, line.b, 0.45);
    }
    for (const cw of city.crosswalks) {
      const r = cw.rect;
      if (cw.axis === 'y') {
        for (let y = r.y0 + 0.4; y < r.y1 - 0.3; y += 1.2) paint.stripe('paint', [r.x0 + 0.2, y], [r.x1 - 0.2, y], 0.6);
      } else {
        for (let x = r.x0 + 0.4; x < r.x1 - 0.3; x += 1.2) paint.stripe('paint', [x, r.y0 + 0.2], [x, r.y1 - 0.2], 0.6);
      }
    }
    paint.build(g);

    this.buildSignalsAndSigns(city, g);
    this.buildBuildings(city, g, rng);
    this.scene.add(g);
  }

  private buildSignalsAndSigns(city: City, g: THREE.Group): void {
    const poles = new Batch();
    for (const I of city.intersections.values()) {
      for (const arm of I.arms) {
        const dIn = OPPOSITE[arm];
        const d = VEC[dIn];
        const r = VEC[RIGHT_OF[dIn]];
        const st = arm === 'E' || arm === 'W' ? I.ew : I.ns;
        const travel = st.section.lanes * st.section.laneWidth;
        if (I.control === 'signal') {
          // Head on a mast arm across the intersection, over the approach lanes.
          const farCross = arm === 'E' || arm === 'W' ? I.ns.halfWidth : I.ew.halfWidth;
          const far = farCross + city.config.geometry.crosswalkWidth + 1.2;
          const cx = I.x + d[0] * far + r[0] * (travel / 2);
          const cy = I.y + d[1] * far + r[1] * (travel / 2);
          const poleX = I.x + d[0] * far + r[0] * (st.halfWidth + 1.2);
          const poleY = I.y + d[1] * far + r[1] * (st.halfWidth + 1.2);
          poles.add('pole', boxGeo(0.22, 5.8, 0.22, poleX, 2.9, -poleY));
          const armLen = Math.hypot(poleX - cx, poleY - cy) + 0.4;
          poles.add('pole', boxGeo(armLen, 0.14, 0.14, (poleX + cx) / 2, 5.55, -(poleY + cy) / 2, Math.atan2(-(poleY - cy), poleX - cx) * -1));
          const head = new THREE.Group();
          const housing = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.2, 0.42), flat(C('lampOff')));
          head.add(housing);
          const lamps = [0.38, 0, -0.38].map((y) => {
            const l = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.06), this.lampMats.red[0]!);
            l.position.set(0, y, 0.23);
            head.add(l);
            return l;
          }) as unknown as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
          head.position.set(cx, 4.95, -cy);
          // Face the approaching traffic.
          head.rotation.y = Math.atan2(-d[0], d[1]) + PI;
          g.add(head);
          this.heads.push({ I, arm, lamps, state: '' });
        } else if (I.stopArms.includes(arm)) {
          const set = city.config.geometry.stopLineSetback;
          const along = (arm === 'E' || arm === 'W' ? I.ns.halfWidth : I.ew.halfWidth) + set + 0.6;
          const sx = I.x - d[0] * along + r[0] * (st.halfWidth + 1.0);
          const sy = I.y - d[1] * along + r[1] * (st.halfWidth + 1.0);
          poles.add('pole', boxGeo(0.1, 2.3, 0.1, sx, 1.15, -sy));
          const sign = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 8), flat(C('signRed')));
          sign.rotation.x = PI / 2;
          sign.rotation.z = PI / 8;
          const holder = new THREE.Group();
          holder.add(sign);
          const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.47, 0.03, 8), flat(C('signWhite')));
          rim.rotation.x = PI / 2;
          rim.rotation.z = PI / 8;
          rim.position.z = -0.03;
          holder.add(rim);
          holder.position.set(sx, 2.3, -sy);
          holder.rotation.y = Math.atan2(-d[0], d[1]) + PI;
          g.add(holder);
        }
      }
    }
    // Speed limit signs at the start of each block.
    for (const lane of city.lanes) {
      if (lane.laneIndex !== lane.laneCount! - 1) continue;
      const st = lane.street!;
      const d = VEC[lane.dir!];
      const r = VEC[RIGHT_OF[lane.dir!]];
      const p = startPoint(lane.path);
      const base = lane.laneIndex! + 0.5;
      const out = st.halfWidth - base * st.section.laneWidth + 0.9;
      const x = p[0] + d[0] * 6 + r[0] * out;
      const y = p[1] + d[1] * 6 + r[1] * out;
      poles.add('pole', boxGeo(0.08, 2.0, 0.08, x, 1.0, -y));
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.65, 0.04), flat(C('signWhite')));
      sign.position.set(x, 2.2, -y);
      sign.rotation.y = Math.atan2(-d[0], d[1]) + PI;
      g.add(sign);
    }
    poles.build(g);
  }

  private buildBuildings(city: City, g: THREE.Group, rng: Rng): void {
    const walls = new Batch();
    const trunks: THREE.Matrix4[] = [];
    const leaves: THREE.Matrix4[] = [];
    const houseWalls = ['cream', 'sand', 'brickLight', 'teal', 'slate'];
    const roofs = ['roof', 'roofDark', 'brickDark'];
    const shopWalls = ['brick', 'sand', 'slate', 'teal', 'cream', 'brickDark'];
    const awnings = ['carRed', 'carGreen', 'carBlue', 'egoStripe', 'carYellow'];
    const tree = (x: number, y: number, scale = 1) => {
      trunks.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 1.1 * scale, -y), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale)));
      leaves.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 3.1 * scale, -y), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rng.range(0, PI), 0)), new THREE.Vector3(scale, scale * rng.range(0.85, 1.15), scale)));
    };
    for (const b of city.blocks) {
      const r = b.rect;
      const sw = Math.min(...Object.values(b.sides).map((st) => st!.section.sidewalk));
      const x0 = r.x0 + sw;
      const x1 = r.x1 - sw;
      const y0 = r.y0 + sw;
      const y1 = r.y1 - sw;
      const business = b.district === 'business';
      // Each side of the block faces a street; build along the sides facing busy streets first.
      const sides: Array<[Dir, Pt, Pt]> = [
        ['S', [x0, y0], [x1, y0]],
        ['N', [x1, y1], [x0, y1]],
        ['W', [x0, y1], [x0, y0]],
        ['E', [x1, y0], [x1, y1]],
      ];
      for (const [side, a, bpt] of sides) {
        const street = b.sides[side]!;
        const shop = street.section.district === 'business';
        const len = Math.hypot(bpt[0] - a[0], bpt[1] - a[1]);
        const ux = (bpt[0] - a[0]) / len;
        const uy = (bpt[1] - a[1]) / len;
        // Inward normal (into the block).
        const nx = -uy;
        const ny = ux;
        let s = 6;
        while (s < len - 6) {
          const w = shop ? rng.range(10, 17) : rng.range(8, 10);
          if (s + w > len - 6) break;
          const depth = shop ? rng.range(11, 15) : rng.range(7, 8.5);
          const set = shop ? 0.2 : rng.range(3.5, 5);
          const cx = a[0] + ux * (s + w / 2) + nx * (set + depth / 2);
          const cy = a[1] + uy * (s + w / 2) + ny * (set + depth / 2);
          const rot = Math.atan2(uy, ux);
          if (shop) {
            const h = rng.range(7, 14);
            const wall = rng.pick(shopWalls);
            walls.add(wall, boxGeo(w - 0.3, h, depth, cx, h / 2, -cy, rot));
            // Window bands on the street face, an awning over the shop front.
            const fx = cx - nx * (depth / 2 + 0.06);
            const fy = cy - ny * (depth / 2 + 0.06);
            for (let fl = 3.6; fl < h - 1; fl += 3.3) walls.add('window', boxGeo(w - 1.6, 1.3, 0.12, fx, fl + 0.6, -fy, rot));
            walls.add('windowLit', boxGeo(w - 2.2, 2.0, 0.12, fx, 1.3, -fy, rot));
            walls.add(rng.pick(awnings), boxGeo(w - 1.2, 0.3, 1.4, cx - nx * (depth / 2 + 0.7), 2.75, -(cy - ny * (depth / 2 + 0.7)), rot));
            walls.add('concreteDark', boxGeo(w - 0.1, 0.5, depth + 0.1, cx, h + 0.25, -cy, rot));
          } else {
            const h = rng.range(4.2, 5.6);
            const wall = rng.pick(houseWalls);
            walls.add(wall, boxGeo(w, h, depth, cx, h / 2, -cy, rot));
            // A pitched roof: a triangular prism along the house.
            const roof = new THREE.CylinderGeometry(depth * 0.62, depth * 0.62, w + 0.4, 3, 1);
            roof.rotateZ(PI / 2);
            roof.rotateX(PI / 2 + PI);
            roof.scale(1, 0.45, 1);
            roof.rotateY(rot);
            roof.translate(cx, h + depth * 0.13, -cy);
            walls.add(rng.pick(roofs), roof);
            const fx = cx - nx * (depth / 2 + 0.06);
            const fy = cy - ny * (depth / 2 + 0.06);
            walls.add('window', boxGeo(1.2, 1.2, 0.1, fx + ux * (w * 0.25), 2.4, -(fy + uy * (w * 0.25)), rot));
            walls.add('window', boxGeo(1.2, 1.2, 0.1, fx - ux * (w * 0.25), 2.4, -(fy - uy * (w * 0.25)), rot));
            walls.add('roofDark', boxGeo(1.0, 2.0, 0.1, fx, 1.0, -fy, rot));
            if (rng.chance(0.7)) tree(a[0] + ux * (s + w / 2) + nx * 1.6, a[1] + uy * (s + w / 2) + ny * 1.6, rng.range(0.8, 1.15));
          }
          s += w + (shop ? 0.4 : rng.range(3, 5));
        }
        // Street trees in the sidewalk on residential streets.
        if (!shop && !business) {
          for (let t = 12; t < len - 10; t += rng.range(13, 17)) tree(a[0] + ux * t - nx * (sw - 1.0), a[1] + uy * t - ny * (sw - 1.0), rng.range(0.85, 1.1));
        }
      }
      // A few trees in the middle of residential blocks.
      if (!business) for (let i = 0; i < 6; i++) tree(rng.range(x0 + 14, x1 - 14), rng.range(y0 + 14, y1 - 14), rng.range(1, 1.4));
    }
    // Trees and low buildings outside the ring road, so the edge of town isn't bare.
    const o = city.outer.rect;
    for (let i = 0; i < 70; i++) {
      const side = i % 4;
      const t = rng.range(-30, 330);
      const out = rng.range(10, 40);
      const x = side === 0 ? t : side === 1 ? o.x1 + out : side === 2 ? t : o.x0 - out;
      const y = side === 0 ? o.y0 - out : side === 1 ? t : side === 2 ? o.y1 + out : t;
      tree(x, y, rng.range(1.1, 1.7));
    }
    walls.build(g);
    this.addTrees(g, trunks, leaves);
  }

  private addTrees(g: THREE.Group, trunks: THREE.Matrix4[], leaves: THREE.Matrix4[]): void {
    if (!trunks.length) return;
    const trunk = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 2.2, 0.3), flat(C('trunk')), trunks.length);
    trunks.forEach((m, i) => trunk.setMatrixAt(i, m));
    const leaf = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.8, 0), flat(C('leaf')), leaves.length);
    leaves.forEach((m, i) => leaf.setMatrixAt(i, m));
    g.add(trunk, leaf);
  }

  // --- The parking lot ------------------------------------------------------

  private buildLot(): void {
    const g = new THREE.Group();
    const lot = CONE_COURSE.lot;
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(lot.x1 - lot.x0, lot.y1 - lot.y0, Math.ceil((lot.x1 - lot.x0) / 5), Math.ceil((lot.y1 - lot.y0) / 5)), flat(C('asphaltLight')));
    pad.rotation.x = -PI / 2;
    pad.position.set((lot.x0 + lot.x1) / 2, 0, -(lot.y0 + lot.y1) / 2);
    g.add(pad);
    const paint = new Batch();
    for (const row of CONE_COURSE.stallRows) {
      const vertical = 'x' in row;
      const a0 = vertical ? row.y0! : row.x0!;
      const a1 = vertical ? row.y1! : row.x1!;
      for (let a = a0; a <= a1 + 0.01; a += 2.8) {
        if (vertical) paint.stripe('paint', [row.x! - 2.6, a], [row.x! + 2.6, a], 0.12);
        else paint.stripe('paint', [a, row.y! - 2.6], [a, row.y! + 2.6], 0.12);
      }
    }
    paint.build(g);
    const trunks: THREE.Matrix4[] = [];
    const leaves: THREE.Matrix4[] = [];
    for (const isl of CONE_COURSE.islands) {
      g.add(slab(roundedRect(isl.x0, isl.y0, isl.x1, isl.y1, isl.r, 0.6), 0.18, C('concrete')));
      g.add(slab(roundedRect(isl.x0 + 0.4, isl.y0 + 0.4, isl.x1 - 0.4, isl.y1 - 0.4, Math.max(0.5, isl.r - 0.4), 0.6), 0.03, C('grass'), [], 0.18));
      for (let x = isl.x0 + 3; x < isl.x1 - 2; x += 6) {
        for (let y = isl.y0 + 3; y < isl.y1 - 2; y += 7) {
          trunks.push(new THREE.Matrix4().makeTranslation(x, 1.25, -y));
          leaves.push(new THREE.Matrix4().makeTranslation(x, 3.3, -y));
        }
      }
    }
    // Low walls round the lot, a warehouse behind it.
    const walls = new Batch();
    const L = CONE_COURSE.lot;
    walls.add('concreteMid', boxGeo(L.x1 - L.x0, 1.1, 0.4, (L.x0 + L.x1) / 2, 0.55, -L.y0));
    walls.add('concreteMid', boxGeo(L.x1 - L.x0, 1.1, 0.4, (L.x0 + L.x1) / 2, 0.55, -L.y1));
    walls.add('concreteMid', boxGeo(0.4, 1.1, L.y1 - L.y0, L.x0, 0.55, -(L.y0 + L.y1) / 2));
    walls.add('concreteMid', boxGeo(0.4, 1.1, L.y1 - L.y0, L.x1, 0.55, -(L.y0 + L.y1) / 2));
    walls.add('slate', boxGeo(60, 9, 18, 30, 4.5, -(L.y1 + 16)));
    walls.add('window', boxGeo(50, 1.4, 0.2, 30, 5.5, -(L.y1 + 6.9)));
    walls.add('sand', boxGeo(26, 7, 20, -34, 3.5, -20));
    walls.build(g);
    this.addTrees(g, trunks, leaves);
    this.scene.add(g);
  }

  dispose(): void {
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }
}

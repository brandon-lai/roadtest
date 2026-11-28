/**
 * Car meshes built from a car's dimensions, low-poly so they read cleanly as
 * pixel art. Local frame: origin at the rear axle on the ground, +x forward,
 * +y up, +z to the car's right. Rotate by the heading about +y.
 */
import * as THREE from 'three';

export type CarKind = 'test' | 'sedan' | 'hatch' | 'suv' | 'van';

export interface CarLook {
  kind: CarKind;
  length: number;
  width: number;
  height: number;
  rearOverhang: number;
  wheelbase: number;
  body: THREE.Color;
  bodyDark: THREE.Color;
  glass: THREE.Color;
  tyre: THREE.Color;
  light: THREE.Color;
  tail: THREE.Color;
  stripe?: THREE.Color;
  /** Interior only: the dashboard and its top edge. */
  dash?: THREE.Color;
  dashTop?: THREE.Color;
}

const materials = new Map<string, THREE.MeshLambertMaterial>();
export function flat(color: THREE.Color): THREE.MeshLambertMaterial {
  const key = color.getHexString();
  let m = materials.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color, flatShading: true });
    materials.set(key, m);
  }
  return m;
}

function box(w: number, h: number, d: number, color: THREE.Color, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), flat(color));
  m.position.set(x, y, z);
  return m;
}

/** The outside of a car, as other people and the chase camera see it. */
export function buildCarMesh(look: CarLook): THREE.Group {
  const g = new THREE.Group();
  const { length: L, width: W, height: H, rearOverhang: ro } = look;
  const rear = -ro;
  const front = L - ro;
  const bodyTop = look.kind === 'van' ? H * 0.55 : look.kind === 'suv' ? H * 0.58 : H * 0.6;
  const groundGap = 0.22;
  g.add(box(L, bodyTop - groundGap, W, look.body, (rear + front) / 2, (bodyTop + groundGap) / 2, 0));
  // Greenhouse: glass box with a body-coloured roof.
  let c0: number;
  let c1: number;
  if (look.kind === 'van') {
    c0 = rear + 0.1;
    c1 = front - 0.9;
  } else if (look.kind === 'hatch' || look.kind === 'suv') {
    c0 = rear + 0.25;
    c1 = front - 1.35;
  } else {
    c0 = rear + 0.75;
    c1 = front - 1.55;
  }
  const roofH = 0.07;
  g.add(box(c1 - c0, H - bodyTop - roofH, W - 0.12, look.glass, (c0 + c1) / 2, (bodyTop + H - roofH) / 2, 0));
  g.add(box(c1 - c0 + 0.05, roofH, W - 0.08, look.body, (c0 + c1) / 2, H - roofH / 2, 0));
  if (look.stripe) {
    for (const side of [-1, 1]) g.add(box(L * 0.92, 0.12, 0.02, look.stripe, (rear + front) / 2, bodyTop - 0.18, side * (W / 2 + 0.005)));
    g.add(box(0.6, 0.22, 0.34, look.stripe, (c0 + c1) / 2, H + 0.11, 0));
  }
  // Wheels, lights.
  for (const wx of [0, look.wheelbase]) for (const side of [-1, 1]) g.add(box(0.66, 0.62, 0.24, look.tyre, wx, 0.31, side * (W / 2 - 0.1)));
  for (const side of [-1, 1]) {
    g.add(box(0.06, 0.14, 0.34, look.light, front + 0.01, bodyTop - 0.2, side * (W / 2 - 0.3)));
    g.add(box(0.06, 0.14, 0.34, look.tail, rear - 0.01, bodyTop - 0.18, side * (W / 2 - 0.3)));
  }
  return g;
}

/**
 * What the driver sees of their own car: the hood ahead and the top of the
 * dashboard. Gives a model a reference for where its car's edges are.
 */
export function buildInteriorMesh(look: CarLook, eye: { forward: number; up: number }): THREE.Group {
  const g = new THREE.Group();
  const { length: L, width: W, rearOverhang: ro } = look;
  const front = L - ro;
  // The dash: a dark band across the bottom of the windshield view.
  // Its far edge sits about 21 degrees below the eye: the bottom tenth of the frame.
  const dashFrom = eye.forward + 0.35;
  const dashTo = eye.forward + 0.6;
  const dashTop = eye.up - 0.23;
  g.add(box(dashTo - dashFrom, 0.22, W - 0.12, look.dash ?? look.bodyDark, (dashFrom + dashTo) / 2, dashTop - 0.11, 0));
  g.add(box(0.04, 0.02, W - 0.14, look.dashTop ?? look.bodyDark, dashTo - 0.02, dashTop + 0.005, 0));
  // The hood slopes down toward the nose, as on a real sedan; the stripe makes it read as the car's own.
  const hoodStart = dashTo - 0.05;
  const back = eye.up - 0.27;
  const nose = eye.up - 0.56;
  const slope = -Math.atan2(back - nose, front - hoodStart);
  const hood = new THREE.Mesh(new THREE.BoxGeometry(front - hoodStart, 0.05, W - 0.06), flat(look.body));
  hood.position.set((hoodStart + front) / 2, (back + nose) / 2, 0);
  hood.rotation.z = slope;
  g.add(hood);
  if (look.stripe) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(front - hoodStart, 0.052, 0.34), flat(look.stripe));
    stripe.position.set((hoodStart + front) / 2, (back + nose) / 2 + 0.002, 0);
    stripe.rotation.z = slope;
    g.add(stripe);
  }
  g.add(box(0.05, 0.1, W - 0.1, look.bodyDark, front - 0.02, nose - 0.03, 0));
  return g;
}

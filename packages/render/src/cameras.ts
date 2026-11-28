/**
 * The two cameras. The driver rig sits at the test car's driver's eyes and is
 * all a model ever sees: the windshield view with a rearview mirror inset, and
 * on request a look over either shoulder or back through the rear window. The
 * chase camera floats behind and above for viewers; it is never sent to a model.
 *
 * Simulation coordinates are x east, y north on the ground. three.js is y-up,
 * so a sim point (x, y) sits at (x, 0, -y) and a heading h faces (cos h, 0, -sin h).
 */
import renderConfig from '@roadtest/config/render.json';
import * as THREE from 'three';

export const LAYER_WORLD = 0;
export const LAYER_EXTERIOR = 1;
export const LAYER_INTERIOR = 2;

export type View = 'front' | 'left' | 'right' | 'rear';

export interface Pose {
  x: number;
  y: number;
  heading: number;
}

export interface EyeSpec {
  driverEye: { forward: number; left: number; up: number };
  mirror: { forward: number; up: number };
}

const mf = renderConfig.modelFrame;
const vw = renderConfig.viewer;
const DEG = Math.PI / 180;

function aim(cam: THREE.PerspectiveCamera, px: number, py: number, pz: number, heading: number, pitchDeg: number): void {
  cam.position.set(px, py, pz);
  const d = 10;
  cam.lookAt(px + Math.cos(heading) * d, py + Math.tan(pitchDeg * DEG) * d, pz - Math.sin(heading) * d);
}

export class DriverRig {
  readonly front: THREE.PerspectiveCamera;
  readonly mirror: THREE.PerspectiveCamera;
  readonly left: THREE.PerspectiveCamera;
  readonly right: THREE.PerspectiveCamera;
  readonly rear: THREE.PerspectiveCamera;

  constructor(readonly eye: EyeSpec) {
    const aspect = mf.width / mf.height;
    this.front = new THREE.PerspectiveCamera(mf.fovDeg, aspect, 0.08, 400);
    this.left = new THREE.PerspectiveCamera(mf.fovDeg, aspect, 0.08, 400);
    this.right = new THREE.PerspectiveCamera(mf.fovDeg, aspect, 0.08, 400);
    this.rear = new THREE.PerspectiveCamera(mf.fovDeg, aspect, 0.08, 400);
    this.mirror = new THREE.PerspectiveCamera(mf.mirror.fovDeg, mf.mirror.width / mf.mirror.height, 0.5, 300);
    this.front.layers.enable(LAYER_INTERIOR);
  }

  update(p: Pose): void {
    const e = this.eye.driverEye;
    const c = Math.cos(p.heading);
    const s = Math.sin(p.heading);
    // Driver's eyes: forward of the rear axle, to the left of centre.
    const ex = p.x + c * e.forward - s * e.left;
    const ey = p.y + s * e.forward + c * e.left;
    aim(this.front, ex, e.up, -ey, p.heading, mf.pitchDeg);
    aim(this.left, ex, e.up, -ey, p.heading + mf.sideYawDeg * DEG, mf.pitchDeg);
    aim(this.right, ex, e.up, -ey, p.heading - mf.sideYawDeg * DEG, mf.pitchDeg);
    aim(this.rear, ex, e.up, -ey, p.heading + Math.PI, mf.pitchDeg);
    const m = this.eye.mirror;
    aim(this.mirror, p.x + c * m.forward, m.up, -(p.y + s * m.forward), p.heading + Math.PI, -1.5);
  }

  camera(view: View): THREE.PerspectiveCamera {
    return view === 'front' ? this.front : view === 'left' ? this.left : view === 'right' ? this.right : this.rear;
  }
}

/** Behind and above the car, easing after it so turns read smoothly. */
export class ChaseCamera {
  readonly camera: THREE.PerspectiveCamera;
  private heading = 0;
  private placed = false;
  private readonly focus = new THREE.Vector3();

  constructor(aspect = vw.width / vw.height) {
    this.camera = new THREE.PerspectiveCamera(vw.fovDeg, aspect, 0.5, 600);
    this.camera.layers.enable(LAYER_EXTERIOR);
  }

  /** `cx, cy`: the car's body centre. `dt` 0 snaps straight to the car. */
  update(cx: number, cy: number, heading: number, dt: number, back = vw.back, up = vw.up): void {
    if (!this.placed || dt <= 0) {
      this.heading = heading;
      this.focus.set(cx, 0, -cy);
      this.placed = true;
    } else {
      let dh = heading - this.heading;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      const k = 1 - Math.exp(-vw.followRate * dt);
      this.heading += dh * k;
      this.focus.lerp(new THREE.Vector3(cx, 0, -cy), Math.min(1, k * 2.2));
    }
    const c = Math.cos(this.heading);
    const s = Math.sin(this.heading);
    const fx = this.focus.x + c * vw.lookAhead;
    const fz = this.focus.z - s * vw.lookAhead;
    this.camera.position.set(this.focus.x - c * back, up, this.focus.z + s * back);
    this.camera.lookAt(fx, 0.6, fz);
  }
}

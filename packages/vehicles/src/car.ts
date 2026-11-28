/**
 * Car model: settings -> physics values, and one fixed step of motion.
 *
 * Kinematic bicycle about the rear axle. Steering is rate-limited (so a request
 * takes time to build up, as on a real wheel) and speed tracks a target with
 * bounded acceleration and braking. All trigonometry goes through the
 * deterministic helpers so a replay in any browser lands on the same bits.
 */
import vehicles from '@roadtest/config/vehicles.json';
import { clamp, dcos, dsin, dtan, PI, toMps, wrapAngle } from '@roadtest/sim';

export interface CarSpec {
  name: string;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  rearOverhang: number;
  maxSteerDeg: number;
  steerRatePctPerS: number;
  steerRateAtRestPctPerS: number;
  maxAccel: number;
  maxBrake: number;
  emergencyBrake: number;
  speedGain: number;
  minApproachRate: number;
  coastDecel: number;
  maxSpeedMph: number;
  maxReverseMph: number;
  driverEye: { forward: number; left: number; up: number };
  mirror: { forward: number; up: number };
}

export interface CarState {
  /** Rear-axle centre. */
  x: number;
  y: number;
  /** Radians, counter-clockwise from +x (east). */
  heading: number;
  /** Signed m/s: negative while reversing. */
  speed: number;
  /** Actual steering, -100 (full left) to 100 (full right). */
  steer: number;
  odometer: number;
}

/** A target to track, as a model's set_motion or stop_now produces. */
export interface TargetInput {
  kind: 'target';
  /** Signed m/s. */
  targetSpeed: number;
  targetSteer: number;
  /** 'emergency' is stop_now: maximum braking. */
  braking: 'normal' | 'emergency';
}

/** Pedals, as a person at a keyboard produces. */
export interface PedalInput {
  kind: 'pedals';
  throttle: number;
  brake: number;
  reverse: boolean;
  targetSteer: number;
}

export type CarInput = TargetInput | PedalInput;

export const TEST_CAR: CarSpec = vehicles.testCar;

export function createCarState(x: number, y: number, heading: number): CarState {
  return { x, y, heading, speed: 0, steer: 0, odometer: 0 };
}

const STOPPED = 0.02;

function approach(v: number, vt: number, accel: number, decel: number, spec: CarSpec, dt: number): number {
  const dv = vt - v;
  if (dv === 0) return v;
  const speedingUp = Math.abs(vt) > Math.abs(v) && (v === 0 || (vt > 0) === (v > 0));
  const limit = (speedingUp ? accel : decel) * dt;
  let step = Math.max(spec.speedGain * Math.abs(dv), spec.minApproachRate) * dt;
  if (step > limit) step = limit;
  if (step > Math.abs(dv)) step = Math.abs(dv);
  return v + (dv > 0 ? step : -step);
}

/** Advance one fixed step. Mutates `s`. */
export function stepCar(spec: CarSpec, s: CarState, input: CarInput, dt: number): void {
  const rolling = Math.abs(s.speed) > 0.3;
  const rate = (rolling ? spec.steerRatePctPerS : spec.steerRateAtRestPctPerS) * dt;
  const steerTarget = clamp(input.targetSteer, -100, 100);
  s.steer += clamp(steerTarget - s.steer, -rate, rate);

  if (input.kind === 'target') {
    let vt = input.targetSpeed;
    // A car cannot reverse direction without stopping first.
    if (vt !== 0 && s.speed !== 0 && vt > 0 !== s.speed > 0) vt = 0;
    if (input.braking === 'emergency') {
      const d = spec.emergencyBrake * dt;
      s.speed = Math.abs(s.speed) <= d ? 0 : s.speed - (s.speed > 0 ? d : -d);
    } else {
      s.speed = approach(s.speed, vt, spec.maxAccel, spec.maxBrake, spec, dt);
    }
    if (vt === 0 && Math.abs(s.speed) < STOPPED) s.speed = 0;
  } else {
    const dir = input.reverse ? -1 : 1;
    const vmax = input.reverse ? toMps(spec.maxReverseMph) : toMps(spec.maxSpeedMph);
    if (input.brake > 0) {
      const d = input.brake * spec.maxBrake * dt;
      s.speed = Math.abs(s.speed) <= d ? 0 : s.speed - (s.speed > 0 ? d : -d);
    } else if (input.throttle > 0 && (s.speed === 0 || s.speed > 0 === dir > 0)) {
      s.speed = clamp(s.speed + dir * input.throttle * spec.maxAccel * dt, -vmax, vmax);
    } else {
      const d = spec.coastDecel * dt;
      s.speed = Math.abs(s.speed) <= d ? 0 : s.speed - (s.speed > 0 ? d : -d);
    }
  }

  const delta = (s.steer / 100) * spec.maxSteerDeg * (PI / 180);
  // Positive steering turns right, which is clockwise: a negative yaw rate.
  const yawRate = (-s.speed * dtan(delta)) / spec.wheelbase;
  const mid = s.heading + yawRate * dt * 0.5;
  s.x += s.speed * dcos(mid) * dt;
  s.y += s.speed * dsin(mid) * dt;
  s.heading = wrapAngle(s.heading + yawRate * dt);
  s.odometer += Math.abs(s.speed) * dt;
}

/** Distance from the rear axle to the middle of the body, along the heading. */
export function centreOffset(spec: Pick<CarSpec, 'length' | 'rearOverhang'>): number {
  return spec.length / 2 - spec.rearOverhang;
}

export function bodyCentre(spec: Pick<CarSpec, 'length' | 'rearOverhang'>, s: Pick<CarState, 'x' | 'y' | 'heading'>) {
  const c = centreOffset(spec);
  return { x: s.x + dcos(s.heading) * c, y: s.y + dsin(s.heading) * c };
}

/** Front bumper midpoint: where stop lines are measured from. */
export function frontPoint(spec: Pick<CarSpec, 'length' | 'rearOverhang'>, s: Pick<CarState, 'x' | 'y' | 'heading'>) {
  const f = spec.length - spec.rearOverhang;
  return { x: s.x + dcos(s.heading) * f, y: s.y + dsin(s.heading) * f };
}

/** Turning radius of the rear axle at full lock, for prompts and planners. */
export function minTurnRadius(spec: CarSpec): number {
  return spec.wheelbase / dtan(spec.maxSteerDeg * (PI / 180));
}

/** The four body corners, for overlap tests: front-left, front-right, rear-right, rear-left. */
export function bodyCorners(spec: Pick<CarSpec, 'length' | 'width' | 'rearOverhang'>, s: Pick<CarState, 'x' | 'y' | 'heading'>) {
  const c = dcos(s.heading);
  const n = dsin(s.heading);
  const f = spec.length - spec.rearOverhang;
  const r = -spec.rearOverhang;
  const w = spec.width / 2;
  const pt = (along: number, left: number) => ({ x: s.x + c * along - n * left, y: s.y + n * along + c * left });
  return [pt(f, w), pt(f, -w), pt(r, -w), pt(r, w)];
}

/**
 * Deterministic trigonometry.
 *
 * JavaScript leaves Math.sin, Math.cos, Math.atan2, Math.hypot, Math.exp and
 * friends to the engine, and engines disagree in the last bits. A replay
 * re-simulated in a visitor's browser has to reach the same state hash as the
 * run recorded in headless Chromium, so simulation code uses these instead.
 * They are built only from + - * / and Math.sqrt, which IEEE 754 fixes exactly,
 * and from Math.round, Math.floor and Math.abs, which are exact.
 *
 * Accuracy is ~1e-16 across the ranges the simulator uses; determinism is the
 * point, not speed.
 */

export const PI = 3.141592653589793;
export const HALF_PI = 1.5707963267948966;
export const TWO_PI = 6.283185307179586;
const QUARTER_PI = 0.7853981633974483;
const TAN_PI_8 = 0.41421356237309503;

function sinPoly(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1 +
      x2 *
        (-1 / 6 +
          x2 *
            (1 / 120 +
              x2 *
                (-1 / 5040 +
                  x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000))))))))
  );
}

function cosPoly(x: number): number {
  const x2 = x * x;
  return (
    1 +
    x2 *
      (-1 / 2 +
        x2 *
          (1 / 24 +
            x2 *
              (-1 / 720 +
                x2 *
                  (1 / 40320 +
                    x2 * (-1 / 3628800 + x2 * (1 / 479001600 + x2 * (-1 / 87178291200 + x2 * (1 / 20922789888000))))))))
  );
}

function reduce(x: number): [number, number] {
  const k = Math.round(x / HALF_PI);
  const r = x - k * HALF_PI;
  return [r, ((k % 4) + 4) % 4];
}

export function dsin(x: number): number {
  const [r, q] = reduce(x);
  switch (q) {
    case 0:
      return sinPoly(r);
    case 1:
      return cosPoly(r);
    case 2:
      return -sinPoly(r);
    default:
      return -cosPoly(r);
  }
}

export function dcos(x: number): number {
  const [r, q] = reduce(x);
  switch (q) {
    case 0:
      return cosPoly(r);
    case 1:
      return -sinPoly(r);
    case 2:
      return -cosPoly(r);
    default:
      return sinPoly(r);
  }
}

export function dtan(x: number): number {
  return dsin(x) / dcos(x);
}

/** atan on [0, tan(pi/8)] by its Taylor series, then range-reduced outward. */
function atanSmall(u: number): number {
  const u2 = u * u;
  let sum = 0;
  for (let n = 23; n >= 0; n--) {
    sum = (n % 2 === 0 ? 1 : -1) / (2 * n + 1) + u2 * sum;
  }
  return u * sum;
}

export function datan(t: number): number {
  const neg = t < 0;
  let a = neg ? -t : t;
  let base = 0;
  let invert = false;
  if (a > 1) {
    a = 1 / a;
    invert = true;
  }
  if (a > TAN_PI_8) {
    base = QUARTER_PI;
    a = (a - 1) / (a + 1);
  }
  let r = base + atanSmall(a);
  if (invert) r = HALF_PI - r;
  return neg ? -r : r;
}

export function datan2(y: number, x: number): number {
  if (x > 0) return datan(y / x);
  if (x < 0) return y >= 0 ? datan(y / x) + PI : datan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  let r = a - TWO_PI * Math.floor((a + PI) / TWO_PI);
  if (r <= -PI) r += TWO_PI;
  return r;
}

export function len(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const MPH = 0.44704;
export const toMps = (mph: number) => mph * MPH;
export const toMph = (mps: number) => mps / MPH;

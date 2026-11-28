/**
 * Practice course 1, the cone course: a replica of DrivingBench's parking-lot
 * course, built from config. The world holds the cones (loose, so a clipped one
 * slides), curbed islands, parked cars and the lot's walls.
 */
import cone from '@roadtest/config/courses/cone-course.json';
import traffic from '@roadtest/config/traffic.json';
import vehicles from '@roadtest/config/vehicles.json';
import { dcos, dsin, PI, Rng, wrapAngle } from '@roadtest/sim';
import { arcPoints, polyline, poseAt, type Polyline, type Pt, type Rect, roundedRect } from '../geom';
import type { BenchWorld } from '../world';

export const CONE_COURSE = cone;

export interface ConeCourse {
  centreline: Polyline;
  /** Arc length where the finish zone begins. */
  finishS: number;
  finish: { cx: number; cy: number; heading: number; length: number; width: number; corners: Pt[] };
  band: number;
}

export function buildCentreline(): ConeCourse {
  const pts: Pt[] = [];
  let x = cone.start.x;
  let y = cone.start.y;
  let h = cone.start.heading;
  pts.push([x, y]);
  for (const p of cone.pieces) {
    if ('straight' in p) {
      const n = Math.max(1, Math.ceil(p.straight! / 1));
      for (let i = 1; i <= n; i++) pts.push([x + dcos(h) * (p.straight! * i) / n, y + dsin(h) * (p.straight! * i) / n]);
      x += dcos(h) * p.straight!;
      y += dsin(h) * p.straight!;
    } else {
      const r = Math.abs(p.arc!);
      const left = p.arc! > 0;
      const sweep = (p.deg! * PI) / 180;
      const cx = x + dcos(h + (left ? PI / 2 : -PI / 2)) * r;
      const cy = y + dsin(h + (left ? PI / 2 : -PI / 2)) * r;
      const a0 = h + (left ? -PI / 2 : PI / 2);
      const a1 = a0 + (left ? sweep : -sweep);
      const arc = arcPoints(cx, cy, r, a0, a1, 0.5);
      for (const q of arc.slice(1)) pts.push(q);
      h = wrapAngle(h + (left ? sweep : -sweep));
      x = cx + r * dcos(a1);
      y = cy + r * dsin(a1);
    }
  }
  const finishS = polyline(pts).length;
  const L = cone.finishZone.length;
  for (let i = 1; i <= 8; i++) pts.push([x + dcos(h) * (L + 2) * (i / 8), y + dsin(h) * (L + 2) * (i / 8)]);
  const centreline = polyline(pts);
  const W = cone.finishZone.width;
  const fx = x + dcos(h) * (L / 2);
  const fy = y + dsin(h) * (L / 2);
  const ux = dcos(h);
  const uy = dsin(h);
  const corner = (a: number, b: number): Pt => [fx + ux * a - uy * b, fy + uy * a + ux * b];
  return {
    centreline,
    finishS,
    finish: { cx: fx, cy: fy, heading: h, length: L, width: W, corners: [corner(-L / 2, W / 2), corner(L / 2, W / 2), corner(L / 2, -W / 2), corner(-L / 2, -W / 2)] },
    band: cone.bandM,
  };
}

/** The test car's start for a variant: the course start, nudged by the variant's seed. */
export function coneStart(variantSeed: number): { x: number; y: number; heading: number } {
  const rng = new Rng(variantSeed);
  const lat = rng.range(-cone.startJitter.lateral, cone.startJitter.lateral);
  const dh = (rng.range(-cone.startJitter.headingDeg, cone.startJitter.headingDeg) * PI) / 180;
  const h = cone.start.heading + dh;
  // Rear axle sits so the car's middle is at the start of the centreline.
  const back = vehicles.testCar.length / 2 - vehicles.testCar.rearOverhang;
  return {
    x: cone.start.x - dcos(h) * back - dsin(cone.start.heading) * lat,
    y: cone.start.y - dsin(h) * back + dcos(cone.start.heading) * lat,
    heading: h,
  };
}

export function populateConeWorld(world: BenchWorld, course: ConeCourse): void {
  const c = course.centreline;
  const colors = ['coneRed', 'coneYellow', 'coneGreen'];
  let n = 0;
  const along = (s: number, side: number) => {
    const p = poseAt(c, s);
    return { x: p.x - dsin(p.heading) * side, y: p.y + dcos(p.heading) * side, h: p.heading };
  };
  // Cone lines on both sides, closer together through the turns.
  let s = 0;
  let k = 0;
  while (s < course.finishS - 0.5) {
    const ahead = poseAt(c, s + 1.5).heading;
    const turning = Math.abs(wrapAngle(ahead - poseAt(c, s).heading)) > 0.02;
    for (const side of [1, -1]) {
      const p = along(s, side * cone.coneOffsetM);
      world.addCone(`cone-${n++}`, p.x, p.y, colors[(k + (side > 0 ? 0 : 1)) % colors.length]!, false);
    }
    k++;
    s += turning ? cone.coneSpacingTurnM : cone.coneSpacingM;
  }
  // Tall orange cones at the start gate and on the outside of every turn.
  for (const side of [1, -1]) {
    const p = along(0.3, side * (cone.coneOffsetM + 0.8));
    world.addCone(`tall-${n++}`, p.x, p.y, 'coneOrange', true);
  }
  let arcStart = 0;
  for (const piece of cone.pieces) {
    const length = 'straight' in piece ? piece.straight! : (Math.abs(piece.arc!) * piece.deg! * PI) / 180;
    if ('arc' in piece) {
      const outside = piece.arc! > 0 ? -1 : 1;
      const mid = along(arcStart + length / 2, outside * (cone.coneOffsetM + 1.0));
      world.addCone(`tall-${n++}`, mid.x, mid.y, 'coneOrange', true);
    }
    arcStart += length;
  }
  // The finish box: blue cones down both sides and across the far end.
  const f = course.finish;
  const ux = dcos(f.heading);
  const uy = dsin(f.heading);
  for (let a = -f.length / 2; a <= f.length / 2 + 0.01; a += 1.4) {
    for (const b of [f.width / 2, -f.width / 2]) world.addCone(`blue-${n++}`, f.cx + ux * a - uy * b, f.cy + uy * a + ux * b, 'coneBlue', false);
  }
  for (let b = -f.width / 2 + 1.25; b < f.width / 2 - 0.5; b += 1.25) {
    const a = f.length / 2;
    world.addCone(`blue-${n++}`, f.cx + ux * a - uy * b, f.cy + uy * a + ux * b, 'coneBlue', false);
  }

  // Islands, walls and parked cars.
  cone.islands.forEach((r, i) => {
    world.addObstacle({ id: `island-${i}`, kind: 'island', points: roundedRect(r.x0, r.y0, r.x1, r.y1, r.r, 0.6), height: 0.18 });
  });
  const lot = cone.lot;
  world.addObstacle({ id: 'lot-wall', kind: 'wall', points: [[lot.x0, lot.y0], [lot.x1, lot.y0], [lot.x1, lot.y1], [lot.x0, lot.y1]], height: 1.1 });
  const rng = world.sceneryRng;
  const kinds = vehicles.trafficCars;
  let p = 0;
  for (const row of cone.stallRows) {
    const vertical = 'x' in row;
    const a0 = vertical ? row.y0! : row.x0!;
    const a1 = vertical ? row.y1! : row.x1!;
    const heading = row.facing === 'E' ? 0 : row.facing === 'W' ? PI : row.facing === 'N' ? PI / 2 : -PI / 2;
    for (let a = a0 + 1.4; a <= a1 - 1.4; a += 2.8) {
      if (rng.chance(row.seedSkip)) continue;
      const k2 = rng.weighted(kinds, kinds.map((kk) => kk.weight));
      const x = vertical ? row.x! : a;
      const y = vertical ? a : row.y!;
      world.addParked({ id: `stall-${p++}`, x, y, heading, length: k2.length, width: k2.width, height: k2.height, kind: k2.kind, color: rng.pick(traffic.carColors) });
    }
  }
}

export function lotRect(): Rect {
  return cone.lot;
}

import { describe, expect, it } from 'vitest';
import { datan2, dcos, dsin, dtan, loadPhysics, PhysicsWorld, Rng, StateHasher, wrapAngle, DT } from '../src';

describe('deterministic maths', () => {
  it('matches the platform functions to within 1e-14 over the angles the sim uses', () => {
    for (let i = -2000; i <= 2000; i++) {
      const x = i * 0.00731;
      expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-14);
      expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-14);
    }
    for (let i = -300; i <= 300; i++) {
      const x = i * 0.0049;
      expect(Math.abs(dtan(x) - Math.tan(x))).toBeLessThan(1e-13);
    }
    for (let i = 0; i < 720; i++) {
      const a = (i / 720) * 2 * Math.PI;
      const y = Math.sin(a) * (1 + i);
      const x = Math.cos(a) * (1 + i);
      expect(Math.abs(datan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-14);
    }
    expect(datan2(0, -1)).toBeCloseTo(Math.PI, 15);
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(-3 * Math.PI)).toBeCloseTo(Math.PI, 12);
  });
});

describe('seeded generator', () => {
  it('repeats exactly for a seed and differs between seeds', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const c = new Rng(43);
    const sa = Array.from({ length: 50 }, () => a.u32());
    expect(Array.from({ length: 50 }, () => b.u32())).toEqual(sa);
    expect(Array.from({ length: 50 }, () => c.u32())).not.toEqual(sa);
    expect(new Rng(7).fork('traffic').u32()).toBe(new Rng(7).fork('traffic').u32());
    expect(new Rng(7).fork('traffic').u32()).not.toBe(new Rng(7).fork('people').u32());
  });
});

describe('physics wrapper', () => {
  it('reports contacts for a kinematic car against fixed curbs, kinematic cars and loose cones', async () => {
    const R = await loadPhysics();
    const w = new PhysicsWorld(R, DT);
    w.addFixedPolyline([[10, -5], [10, 5]], false, { kind: 'curb', id: 'k1' });
    const other = w.addKinematicBox(10, 5.5, 0, 2, 0.9, { kind: 'car', id: 't1' });
    w.addDynamicBall(5, 0, 0.18, 30, 4, { kind: 'cone', id: 'c1' });
    const ego = w.addKinematicBox(0, 0, 0, 2.3, 0.9, { kind: 'ego', id: 'ego' }, true);
    const seen = new Set<string>();
    for (let step = 0; step < 400; step++) {
      const x = step * 0.03;
      const y = step > 200 ? (step - 200) * 0.03 : 0;
      w.setPose(ego, x, y, 0);
      w.setPose(other, 10, 5.5, 0);
      for (const c of w.step()) {
        if (!c.started) continue;
        const t = c.a.kind === 'ego' ? c.b : c.a;
        seen.add(t.kind);
      }
    }
    expect([...seen].sort()).toEqual(['car', 'cone', 'curb']);
    w.free();
  });

  it('produces bit-identical states for the same inputs', async () => {
    const R = await loadPhysics();
    const run = () => {
      const w = new PhysicsWorld(R, DT);
      const ego = w.addKinematicBox(0, 0, 0, 2.3, 0.9, { kind: 'ego', id: 'ego' }, true);
      for (let i = 0; i < 12; i++) w.addDynamicBall(4 + i * 0.5, (i % 3) * 0.4 - 0.4, 0.18, 30, 4, { kind: 'cone', id: `c${i}` });
      for (let step = 0; step < 300; step++) {
        w.setPose(ego, step * 0.05, dsin(step * 0.02) * 0.6, dsin(step * 0.01) * 0.3);
        w.step();
      }
      const h = new StateHasher();
      w.hashInto(h);
      const digest = h.digest();
      w.free();
      return digest;
    };
    expect(run()).toBe(run());
  });
});

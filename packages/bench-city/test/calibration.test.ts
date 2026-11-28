/**
 * The examiner is checked against scripted drivers before any model drives:
 * a careful driver must pass every route with no marks, and every critical
 * error must be triggered by the faulty driver built to make it.
 */
import { describe, expect, it } from 'vitest';
import { BenchSession, COURSE_VARIANTS, type CourseId, driveScripted, type Fault, LicenseExaminer } from '../src';

async function drive(course: CourseId, variant: string, fault: Fault) {
  const s = await BenchSession.create({ course, variant, mode: 'paused', driver: { kind: 'scripted', name: fault, label: fault } });
  await driveScripted(s, fault);
  const r = s.result();
  const critical = s.judge instanceof LicenseExaminer ? (s.judge.result().critical?.rule ?? null) : null;
  s.free();
  return { r, critical };
}

describe('calibration', () => {
  it('the careful driver passes all ten license routes with no marks', async () => {
    for (const variant of COURSE_VARIANTS['license-test']) {
      const { r } = await drive('license-test', variant, 'none');
      expect(r.status, `${variant}: ${r.reason}`).toBe('passed');
      expect(r.metrics.maneuverErrors, variant).toBe(0);
      expect(r.metrics.missedDirections, variant).toBe(0);
    }
  });

  it.each([
    ['red_light', 'red_light'],
    ['stop_sign', 'stop_sign'],
    ['pedestrian', 'pedestrian'],
    ['speeding', 'speeding'],
    ['too_slow', 'too_slow'],
    ['collision', 'collision'],
    ['wrong_side', 'intervention'],
  ] as Array<[Fault, string]>)('the %s driver is failed for %s on some route, and never passes with its error', async (fault, rule) => {
    const hits: string[] = [];
    for (const variant of COURSE_VARIANTS['license-test']) {
      const { r, critical } = await drive('license-test', variant, fault);
      if (critical === rule) hits.push(variant);
      // A faulty driver either makes some critical error or never met its fault; it is never waved through with marks hidden.
      if (r.status === 'passed') expect(critical).toBeNull();
    }
    expect(hits.length, `${fault} never triggered ${rule}`).toBeGreaterThan(0);
  });

  it('the careful driver finishes the cone course inside the corridor', async () => {
    for (const variant of COURSE_VARIANTS['cone-course'].slice(0, 3)) {
      const { r } = await drive('cone-course', variant, 'none');
      expect(r.status, variant).toBe('passed');
      expect(r.metrics.progress, variant).toBe(1);
    }
  });
});

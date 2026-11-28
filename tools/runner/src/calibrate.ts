/**
 * Calibration: the scripted reference drivers take every test variant. The
 * careful driver must pass every one with no marks, and each faulty driver
 * must be failed for the error it was built to make. This is the evidence
 * that the examiner marks what its rulebook says, before any model drives.
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { BenchSession, type CalibrationRow, COURSE_VARIANTS, type CourseId, driveScripted, type Fault, LicenseExaminer, REFERENCE_DRIVERS } from '@roadtest/bench-city';
import { writeRun } from '@roadtest/runlog/node';
import { PUBLIC } from './paths';

export const INTENDED: Record<Fault, string | null> = {
  none: null,
  red_light: 'red_light',
  stop_sign: 'stop_sign',
  pedestrian: 'pedestrian',
  speeding: 'speeding',
  too_slow: 'too_slow',
  collision: 'collision',
  wrong_side: 'intervention',
};

export const slug = (fault: Fault) => (fault === 'none' ? 'careful' : fault.replace(/_/g, '-'));

async function runOne(course: CourseId, variant: string, fault: Fault): Promise<{ session: BenchSession; runId: string }> {
  const info = REFERENCE_DRIVERS[fault];
  const runId = `cal-${slug(fault)}-${variant}`;
  const session = await BenchSession.create({ course, variant, mode: 'paused', driver: { kind: 'scripted', name: `reference-${slug(fault)}`, label: info.label }, runId });
  await driveScripted(session, fault);
  return { session, runId };
}

export async function calibrate(log: (s: string) => void = console.log): Promise<CalibrationRow[]> {
  const rows: CalibrationRow[] = [];
  const outRuns = `${PUBLIC}/runs`;
  await mkdir(outRuns, { recursive: true });
  // Calibration replaces all of its own runs, so a route that no longer shows a driver's error leaves nothing behind.
  for (const id of await readdir(outRuns)) if (id.startsWith('cal-')) await rm(`${outRuns}/${id}`, { recursive: true, force: true });
  const jobs: Array<{ course: CourseId; faults: Fault[] }> = [
    { course: 'license-test', faults: Object.keys(REFERENCE_DRIVERS) as Fault[] },
    { course: 'cone-course', faults: ['none'] },
  ];
  for (const { course, faults } of jobs) {
    for (const fault of faults) {
      const info = REFERENCE_DRIVERS[fault];
      const row: CalibrationRow = { fault, label: info.label, summary: info.summary, course, intended: INTENDED[fault], results: [], asIntended: 0 };
      let published = false;
      for (const variant of COURSE_VARIANTS[course]) {
        const { session, runId } = await runOne(course, variant, fault);
        const r = session.result();
        const critical = session.judge instanceof LicenseExaminer ? (session.judge.result().critical?.rule ?? null) : null;
        const ok = fault === 'none' ? r.status === 'passed' && (r.metrics.maneuverErrors ?? 0) === 0 : critical === INTENDED[fault];
        if (ok) row.asIntended++;
        // Publish every careful run, and the first run where each faulty driver made its error.
        const publish = fault === 'none' || (ok && !published);
        if (publish) {
          published ||= fault !== 'none';
          const dir = `${outRuns}/${runId}`;
          await rm(dir, { recursive: true, force: true });
          await writeRun(dir, session.bundle(null), { gzipSteps: true });
        }
        row.results.push({
          variant,
          status: r.status,
          critical,
          reason: r.reason,
          maneuverErrors: Number(r.metrics.maneuverErrors ?? 0),
          timeS: (r.metrics.timeS as number | null) ?? null,
          runId: publish ? runId : null,
        });
        session.free();
      }
      log(`${course.padEnd(13)} ${info.label.padEnd(18)} ${row.asIntended}/${row.results.length} as intended  ${row.results.map((x) => (x.status === 'passed' ? 'P' : (x.critical ?? x.status).slice(0, 4))).join(' ')}`);
      rows.push(row);
    }
  }
  await mkdir(`${PUBLIC}/data`, { recursive: true });
  await writeFile(`${PUBLIC}/data/calibration.json`, JSON.stringify({ generatedAt: new Date().toISOString(), rows }, null, 1) + '\n');
  return rows;
}

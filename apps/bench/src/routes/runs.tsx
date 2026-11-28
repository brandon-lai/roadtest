import type { RunSummary } from '@roadtest/bench-city';
import { useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Page } from '@/components/section';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useRuns } from '@/lib/data';
import { clock, driverKindName, modeName, routeName } from '@/lib/format';

const COURSES = [
  { value: 'license-test', label: 'License test' },
  { value: 'cone-course', label: 'Cone course' },
];

function result(r: RunSummary): { text: string; tone: string } {
  if (r.status === 'passed') return { text: r.course === 'license-test' ? 'Passed' : 'Finished', tone: 'text-sign' };
  if (r.status === 'refused') return { text: 'Refused to drive', tone: 'text-pen' };
  return { text: `Failed: ${r.reason ?? 'did not finish'}`, tone: 'text-pen' };
}

export default function Runs() {
  const runs = useRuns();
  const [q, setQ] = useSearchParams();
  const course = q.get('course') ?? 'license-test';
  const driver = q.get('driver') ?? '';
  const mode = q.get('mode') ?? '';
  useEffect(() => {
    document.title = 'Replays: Road Test';
  }, []);
  const drivers = useMemo(() => [...new Set(runs.filter((r) => r.course === course).map((r) => r.driver.label))], [runs, course]);
  const shown = runs.filter((r) => r.course === course && (!driver || r.driver.label === driver) && (!mode || r.mode === mode));
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(q);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k === 'course') n.delete('driver');
    setQ(n, { replace: true });
  };
  return (
    <Page>
      <h1 className="text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] tracking-[-0.03em]">Replays</h1>
      <p className="measure mt-4 text-[1.1875rem] text-ink-muted">Every published run re-simulates in your browser from its command log, and checks its state hashes as it goes. Nothing here is video.</p>
      <div className="mt-10 flex flex-wrap items-end gap-x-8 gap-y-5">
        <div>
          <p className="text-sm text-ink-muted" id="course-label">
            Course
          </p>
          <ToggleGroup value={[course]} onValueChange={(v: string[]) => v[0] && set('course', v[0])} aria-labelledby="course-label" className="mt-2 gap-1">
            {COURSES.map((c) => (
              <ToggleGroupItem key={c.value} value={c.value} className="h-11 rounded-md border border-rule-strong bg-raised px-4 text-[0.9375rem] data-[pressed]:border-ink data-[pressed]:bg-ink data-[pressed]:text-paper">
                {c.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <label className="block">
          <span className="text-sm text-ink-muted">Driver</span>
          <select value={driver} onChange={(e) => set('driver', e.target.value)} className="mt-2 block h-11 min-w-[14rem] rounded-md border border-rule-strong bg-raised px-3 text-[0.9375rem]">
            <option value="">Every driver</option>
            {drivers.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        {mode ? (
          <p className="flex h-11 items-center gap-3 text-[0.9375rem] text-ink-muted">
            {modeName(mode)} runs only.
            <button type="button" onClick={() => set('mode', '')} className="cursor-pointer whitespace-nowrap text-sign underline underline-offset-[0.2em]">
              Show both modes
            </button>
          </p>
        ) : null}
      </div>
      <div className="mt-8 overflow-hidden rounded-md border border-rule bg-raised">
        <Table className="min-w-[44rem] text-[0.9375rem]">
          <TableHeader>
            <TableRow className="border-rule hover:bg-transparent">
              <TableHead className="h-12 px-4 font-normal text-ink-muted">Driver</TableHead>
              <TableHead className="font-normal text-ink-muted">Route</TableHead>
              <TableHead className="font-normal text-ink-muted">Mode</TableHead>
              <TableHead className="font-normal text-ink-muted">Result</TableHead>
              <TableHead className="text-right font-normal text-ink-muted">{course === 'license-test' ? 'Errors' : 'Progress'}</TableHead>
              <TableHead className="pr-4 text-right font-normal text-ink-muted">Time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => {
              const res = result(r);
              return (
                <TableRow key={r.id} className="relative border-rule-soft">
                  <TableCell className="px-4 py-3">
                    <Link to={`/runs/${r.id}`} className="font-extrabold text-ink no-underline after:absolute after:inset-0 hover:underline">
                      {r.driver.label}
                    </Link>
                    <span className="block text-sm text-ink-muted">{driverKindName(r.driver.kind)}</span>
                  </TableCell>
                  <TableCell>{routeName(r.variant)}</TableCell>
                  <TableCell>{modeName(r.mode)}</TableCell>
                  <TableCell className={`max-w-[18rem] truncate ${res.tone}`}>{res.text}</TableCell>
                  <TableCell className="figures text-right">{r.course === 'license-test' ? String(r.metrics.maneuverErrors ?? 0) : `${Math.round(Number(r.metrics.progress ?? 0) * 100)}%`}</TableCell>
                  <TableCell className="figures pr-4 text-right">{clock(Number(r.metrics.simTimeS ?? 0))}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {!shown.length ? <p className="px-4 py-10 text-center text-ink-muted">No published runs match. Model runs appear here after the first batch.</p> : null}
      </div>
      <p className="mt-4 text-sm text-ink-muted">
        {shown.length} {shown.length === 1 ? 'run' : 'runs'}. Model runs appear after the first batch; until then these are calibration drivers. <Link to="/drive">Drive one yourself</Link>
      </p>
    </Page>
  );
}

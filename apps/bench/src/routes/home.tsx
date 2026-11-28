import type { CalibrationRow, CrashEntry, ModelRow } from '@roadtest/bench-city';
import { cn } from 'cn';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Suspense, use, useRef } from 'react';
import { Link } from 'react-router';
import { ClipTile } from '@/components/clip-tile';
import { LicenseCardImage } from '@/components/license-card';
import { Loading, Page, Section } from '@/components/section';
import { TickBox, TickLegend, type TickState } from '@/components/tick-box';
import { Button, buttonVariants } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { load, useCrashReel, useLeaderboard } from '@/lib/data';
import { clock, percent, plural, routeName, seconds, usd } from '@/lib/format';

interface RuleInfo {
  id: string;
  kind: string;
  title: string;
  cardText: string;
  definition: string;
}
const useRules = () => use(load<{ rules: RuleInfo[]; maxManeuverErrors: number }>('/data/rules.json'));

export default function Home() {
  return (
    <Page>
      <Suspense fallback={<Loading label="Loading the score sheet" />}>
        <Hero />
        <LeaderboardSection />
        <CalibrationSection />
        <CrashReel />
      </Suspense>
      <HowItWorks />
    </Page>
  );
}

function Hero() {
  const lb = useLeaderboard();
  const ranked = lb.models.filter((m) => m.license.paused);
  const top = ranked[0];
  const lined = lb.models.filter((m) => m.enabled).length;
  return (
    <div className="grid items-center gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1fr)_480px]">
      <div>
        <h1 className="text-[clamp(2.75rem,6vw,4.5rem)] leading-[1.02] tracking-[-0.03em]">Can AI pass its driving test?</h1>
        <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-[1.5] text-ink-muted">
          AI models take a simulated California-style road test, ten attempts each: once with the world paused while they think, and once in real time.
        </p>
        <dl className="mt-7 grid max-w-[34rem] grid-cols-[auto_1fr] rounded-md border border-rule-strong bg-raised">
          <dt className="border-r border-rule px-4 py-3 text-sm text-ink-muted">Results so far</dt>
          <dd className="px-4 py-3">
            {top ? (
              <>
                <strong className="font-extrabold">{top.label}</strong> passed {top.license.paused!.passed} of {top.license.paused!.attempts} paused attempts.
              </>
            ) : (
              <>No model has taken the test yet. The examiner is calibrated, and {plural(lined, 'model')} are lined up for the first batch.</>
            )}
          </dd>
        </dl>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/drive" className={buttonVariants({ size: 'lg' })}>
            Take the test yourself
          </Link>
          <Link to="/rules" className={buttonVariants({ variant: 'outline', size: 'lg' })}>
            Read the examiner’s rules
          </Link>
        </div>
      </div>
      <figure className="justify-self-center lg:justify-self-end">
        <LicenseCardImage
          src={top?.card ?? '/cards/cal-careful-license-01.png'}
          alt={top ? `${top.label}'s license card` : 'License card of the careful calibration driver: passed route 1 with no errors marked'}
          priority
        />
        <figcaption className="mt-5 max-w-[30rem] text-sm text-ink-muted">
          {top ? `${top.label}’s card.` : 'The careful calibration driver’s card. Each model gets one after its ten paused attempts.'}
        </figcaption>
      </figure>
    </div>
  );
}

function rate(s: { passed: number; attempts: number } | null): string {
  return s ? `${s.passed} / ${s.attempts}` : 'Not run';
}

function runsLink(m: ModelRow, course: string, mode: string) {
  return `/runs?driver=${encodeURIComponent(m.label)}&course=${course}&mode=${mode}`;
}

function ModelCells({ m, attempts }: { m: ModelRow; attempts: number }) {
  if (m.status === 'awaiting')
    return (
      <TableCell colSpan={8} className="text-ink-muted">
        <span className="inline-flex items-center gap-3">
          <span className="rounded-sm border border-dashed border-rule-strong px-2 py-0.5 text-sm text-ink">Awaiting first run</span>
          {attempts} attempts per mode on each course once the batch runs.
        </span>
      </TableCell>
    );
  const cone = m.cone.paused;
  return (
    <>
      <TableCell className="figures">{m.license.paused ? <Link className="link" to={runsLink(m, 'license-test', 'paused')}>{rate(m.license.paused)}</Link> : 'Not run'}</TableCell>
      <TableCell className="figures">{m.license.realtime ? <Link className="link" to={runsLink(m, 'license-test', 'realtime')}>{rate(m.license.realtime)}</Link> : <span className="text-ink-muted">Not run</span>}</TableCell>
      <TableCell className="figures">{m.latencyGap === null ? '—' : `${m.latencyGap > 0 ? '+' : ''}${Math.round(m.latencyGap * 100)} pts`}</TableCell>
      <TableCell className="figures">{m.license.paused?.avgErrors ?? '—'}</TableCell>
      <TableCell className="figures">{cone ? <Link className="link" to={runsLink(m, 'cone-course', 'paused')}>{`${percent(cone.meanProgress)}, ${Math.round(cone.completion * cone.attempts)} of ${cone.attempts} done`}</Link> : 'Not run'}</TableCell>
      <TableCell className="figures">{m.mirrorChecks.laneChanges ? `${m.mirrorChecks.checked} of ${m.mirrorChecks.laneChanges}` : '—'}</TableCell>
      <TableCell className="figures">{seconds(m.thinkS)}</TableCell>
      <TableCell className="figures">
        {usd(m.costUsd)}
        {m.refusals ? <span className="block text-sm text-pen">{plural(m.refusals, 'refusal')}</span> : null}
      </TableCell>
    </>
  );
}

function LeaderboardSection() {
  const lb = useLeaderboard();
  const rows = lb.models.filter((m) => m.enabled || m.status !== 'awaiting');
  const slots = lb.models.filter((m) => !m.enabled && m.status === 'awaiting');
  return (
    <Section
      id="leaderboard"
      title="Leaderboard"
      lede={<>License passes out of {lb.attemptsPerMode} attempts per mode. An attempt passes with no critical errors and at most 15 maneuver errors, as on California’s score sheet. Each figure links to the runs behind it.</>}
    >
      <div className="hidden overflow-hidden rounded-md border border-rule bg-raised md:block">
        <Table className="min-w-[62rem] text-[0.9375rem]">
          <TableHeader>
            <TableRow className="border-rule hover:bg-transparent">
              <TableHead className="sticky left-0 z-10 h-12 bg-raised px-4 font-normal text-ink-muted">Model</TableHead>
              <TableHead className="font-normal text-ink-muted">Paused</TableHead>
              <TableHead className="font-normal text-ink-muted">Real time</TableHead>
              <TableHead className="font-normal text-ink-muted">Latency gap</TableHead>
              <TableHead className="font-normal text-ink-muted">Avg. errors</TableHead>
              <TableHead className="font-normal text-ink-muted">Cone course</TableHead>
              <TableHead className="font-normal text-ink-muted">Mirror checks</TableHead>
              <TableHead className="font-normal text-ink-muted">Think time</TableHead>
              <TableHead className="font-normal text-ink-muted">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((m) => (
              <TableRow key={m.id} className="border-rule-soft">
                <TableCell className="sticky left-0 z-10 bg-raised px-4 py-3">
                  <span className="font-extrabold">{m.label}</span>
                  <span className="block text-sm text-ink-muted">{m.snapshot ?? 'Snapshot recorded at first run'}</span>
                </TableCell>
                <ModelCells m={m} attempts={lb.attemptsPerMode} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y divide-rule border-y border-rule md:hidden">
        {rows.map((m) => (
          <li key={m.id} className="py-4">
            <p className="font-extrabold">{m.label}</p>
            <p className="text-sm text-ink-muted">{m.snapshot ?? 'Snapshot recorded at first run'}</p>
            {m.status === 'awaiting' ? (
              <p className="mt-2.5 text-sm text-ink-muted">
                <span className="mr-2 inline-block rounded-sm border border-dashed border-rule-strong px-2 py-0.5 text-ink">Awaiting first run</span>
                {lb.attemptsPerMode} attempts per mode on each course once the batch runs.
              </p>
            ) : (
              <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                {[
                  ['Paused', rate(m.license.paused)],
                  ['Real time', rate(m.license.realtime)],
                  ['Avg. errors', String(m.license.paused?.avgErrors ?? '—')],
                  ['Cone course', m.cone.paused ? `${percent(m.cone.paused.meanProgress)} progress` : 'Not run'],
                  ['Think time', seconds(m.thinkS)],
                  ['Cost', usd(m.costUsd)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ul>
      <p className="measure mt-4 text-sm text-ink-muted">
        {slots.length ? `${slots.map((s) => (s.provider === 'openrouter' ? 'an open-weight model through OpenRouter' : s.label)).join(' and ').replace(/^./, (c) => c.toUpperCase())} join once their models are chosen. ` : ''}
        Latency gap is the paused pass rate minus the real-time pass rate. Think time is the median from a frame to the next command. Cost is tokens at the provider’s list price, and a refusal counts as a failed attempt. No attempt has been rerun.
      </p>
    </Section>
  );
}

function tick(row: CalibrationRow, r: CalibrationRow['results'][number]): TickState {
  if (r.status === 'passed') return row.intended ? 'clear' : 'pass';
  return r.critical === row.intended ? 'intended' : 'other';
}

function boxLabel(row: CalibrationRow, r: CalibrationRow['results'][number]): string {
  const what = r.status === 'passed' ? (row.intended ? 'passed, its fault never came up' : `passed${r.maneuverErrors ? `, ${plural(r.maneuverErrors, 'maneuver error')}` : ', no marks'}`) : `failed: ${r.reason ?? r.critical}`;
  return `${routeName(r.variant)}: ${what}${r.runId ? '. Watch the replay' : ''}`;
}

/** What the boxes add up to, in words: a dash is a pass where the fault never came up, not a miss. */
function Tally({ row }: { row: CalibrationRow }) {
  const n = row.results.length;
  if (!row.intended) {
    const clean = row.results.filter((r) => r.status === 'passed' && r.maneuverErrors === 0).length;
    return <span className="tabular-nums">{clean} of {n} passed clean</span>;
  }
  const hit = row.results.filter((r) => r.status !== 'passed' && r.critical === row.intended).length;
  const never = row.results.filter((r) => r.status === 'passed').length;
  const other = n - hit - never;
  return (
    <span className="tabular-nums">
      Failed for it on {hit} of {n}
      {/* The two lines are separate sentences, so "7 of 10" and "3 never met it" never read as "103". */}
      <span className="sr-only">. </span>
      <span className="block text-ink-muted">{[never ? `${never} never met it` : '', other ? `${other} other error${other === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ') || 'Met it on every route'}</span>
    </span>
  );
}

function Boxes({ row }: { row: CalibrationRow }) {
  return (
    <span className="flex gap-1.5">
      {row.results.map((r) => (
        <TickBox key={r.variant} state={tick(row, r)} label={boxLabel(row, r)} href={r.runId ? `/runs/${r.runId}` : undefined} />
      ))}
    </span>
  );
}

function CalibrationSection() {
  const lb = useLeaderboard();
  const { rules } = useRules();
  const title = new Map(rules.map((r) => [r.id, r.title]));
  const license = lb.calibration.filter((r) => r.course === 'license-test');
  const cone = lb.calibration.find((r) => r.course === 'cone-course');
  const builtTo = (row: CalibrationRow) => (row.intended ? `Fail: ${(title.get(row.intended) ?? row.intended).toLowerCase()}` : 'Pass with no marks');
  const total = lb.calibration.reduce((a, r) => a + r.results.length, 0);
  const published = lb.calibration.reduce((a, r) => a + r.results.filter((x) => x.runId).length, 0);
  return (
    <Section
      id="calibration"
      title="Calibration"
      lede={
        <>
          Before any model drives, scripted drivers take all ten routes. The careful driver has to pass every route with no marks. Each faulty driver has to be failed for the error it was built to make wherever that error comes up, and never for nothing.
        </>
      }
    >
      <TickLegend />
      <div className="mt-6 hidden overflow-hidden rounded-md border border-rule bg-raised md:block">
        <Table className="min-w-[52rem] text-[0.9375rem]">
          <TableHeader>
            <TableRow className="border-rule hover:bg-transparent">
              <TableHead className="h-12 px-4 font-normal text-ink-muted">Driver</TableHead>
              <TableHead className="font-normal text-ink-muted">Built to</TableHead>
              <TableHead className="font-normal text-ink-muted">Routes 1 to 10</TableHead>
              <TableHead className="pr-4 font-normal text-ink-muted">Tally</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {license.map((row) => (
              <TableRow key={row.fault} className="border-rule-soft">
                <TableCell className="px-4 py-3 whitespace-normal">
                  <span className="font-extrabold">{row.label}</span>
                  <span className="block max-w-[22rem] text-sm text-ink-muted">{row.summary}</span>
                </TableCell>
                <TableCell className="text-ink-muted">{builtTo(row)}</TableCell>
                <TableCell>
                  <Boxes row={row} />
                </TableCell>
                <TableCell className="pr-4 whitespace-normal">
                  <Tally row={row} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="mt-6 divide-y divide-rule border-y border-rule md:hidden">
        {license.map((row) => (
          <li key={row.fault} className="py-5">
            <p className="font-extrabold">{row.label}</p>
            <p className="mt-1 text-sm text-ink-muted">{row.summary}</p>
            <p className="mt-3 text-sm">{builtTo(row)}.</p>
            <div className="mt-1 text-sm">
              <Tally row={row} />
            </div>
            <div className="mt-3">
              <Boxes row={row} />
            </div>
          </li>
        ))}
      </ul>
      <p className="measure mt-5 text-sm text-ink-muted">
        {published} of the {total} calibration runs are published as replays: every careful run, and the first route where each faulty driver made its error. Boxes with a replay link to it.
        {cone ? ` On the cone course, the careful driver finished ${cone.asIntended} of ${cone.results.length} seeded starts inside the corridor.` : ''}
      </p>
    </Section>
  );
}

function CrashReel() {
  const entries = useCrashReel();
  const models = entries.filter((e) => e.driverKind === 'model').length;
  const shelf = useRef<HTMLUListElement>(null);
  const step = (dir: 1 | -1) => {
    const el = shelf.current;
    if (!el) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * Math.max(296, el.clientWidth * 0.8), behavior: reduce ? 'auto' : 'smooth' });
  };
  return (
    <Section
      id="crash-reel"
      title="Crash reel"
      lede={<>Every critical error and refusal across all runs, with the last thing the driver said before it. {models ? '' : 'Until the first model batch, these are the calibration drivers.'}</>}
    >
      <div className="-mt-2 mb-5 flex justify-end gap-2">
        <Button variant="outline" size="icon" onClick={() => step(-1)} aria-label="Earlier clips">
          <ChevronLeft className="size-5" aria-hidden />
        </Button>
        <Button variant="outline" size="icon" onClick={() => step(1)} aria-label="More clips">
          <ChevronRight className="size-5" aria-hidden />
        </Button>
      </div>
      {/* The shelf runs to the edge of the window, so a cut-off clip reads as "more this way". */}
      <ul
        ref={shelf}
        className="relative left-1/2 flex w-screen -translate-x-1/2 snap-x snap-mandatory scroll-px-[max(1.5rem,calc((100vw-70rem)/2))] gap-6 overflow-x-auto overscroll-x-contain px-[max(1.5rem,calc((100vw-70rem)/2))] pb-4 lg:scroll-px-[max(2.5rem,calc((100vw-70rem)/2))] lg:px-[max(2.5rem,calc((100vw-70rem)/2))]"
        aria-label="Critical errors"
      >
        {entries.map((e) => (
          <CrashItem key={e.runId} e={e} />
        ))}
      </ul>
    </Section>
  );
}

function CrashItem({ e }: { e: CrashEntry }) {
  const label = `${e.driver}, ${e.title.toLowerCase()}`;
  return (
    <li className="flex w-[272px] shrink-0 snap-start flex-col">
      <ClipTile runId={e.runId} label={label} />
      <p className="mt-4 font-extrabold text-pen">{e.title}</p>
      <p className="text-sm text-ink-muted">
        {e.driver}
        {e.driverKind === 'model' ? '' : ' (calibration)'}, {routeName(e.variant).toLowerCase()} at {clock(e.t)}
      </p>
      <p className="mt-2 text-[0.9375rem]">{e.detail}</p>
      {e.lastReason ? <p className="mt-2 text-[0.9375rem] text-ink-muted">Its last reason: “{e.lastReason}”</p> : null}
      <Link to={`/runs/${e.runId}`} className={cn('link mt-3 text-[0.9375rem]')}>
        Watch the replay
      </Link>
    </li>
  );
}

function HowItWorks() {
  const steps = [
    {
      title: 'The examiner gives directions',
      body: <>“At the next light, turn left.” Each route pulls away from the curb, works through stop signs, signals, turns and lane changes on residential and business streets, then pulls over and backs up.</>,
    },
    {
      title: 'The model drives with four tools',
      body: (
        <>
          <code>observe</code> looks through a camera, <code>set_motion</code> sets steering, speed and duration, <code>set_signal</code> works the indicator and <code>stop_now</code> brakes hard. Every command carries a reason, which becomes the replay caption.
        </>
      ),
    },
    {
      title: 'The examiner marks the sheet',
      body: <>A collision, a red light or stop sign, not yielding to a pedestrian, 10 mph over or under the limit, or the examiner stepping in ends the test at once. Other errors are counted, and 16 fail it.</>,
    },
    {
      title: 'Paused, then real time',
      body: <>Paused freezes the world while the model thinks, so only judgment counts. Real time keeps the world moving, so a slow answer arrives late. The leaderboard reports both.</>,
    },
  ];
  return (
    <Section id="how" title="How the test works">
      <dl className="divide-y divide-rule border-y border-rule">
        {steps.map((s) => (
          <div key={s.title} className="grid gap-x-10 gap-y-2 py-5 md:grid-cols-[18rem_minmax(0,1fr)]">
            <dt className="font-extrabold">{s.title}</dt>
            <dd className="measure text-ink-muted">{s.body}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-8 flex flex-wrap gap-x-6 gap-y-2">
        <Link to="/rules" className="link">
          Every rule the examiner applies
        </Link>
        <Link to="/method" className="link">
          The prompt, tools and method
        </Link>
      </p>
    </Section>
  );
}

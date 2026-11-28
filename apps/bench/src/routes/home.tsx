import type { CalibrationRow, CrashEntry, Leaderboard, ModelRow } from '@roadtest/bench-city';
import { Suspense, use } from 'react';
import { Link } from 'react-router';
import { LicenseCardImage } from '@/components/license-card';
import { Loading, Page, Section } from '@/components/section';
import { TickBox, type TickState } from '@/components/tick-box';
import { buttonVariants } from '@/components/ui/button';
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
  return (
    <div className="grid items-center gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1fr)_480px]">
      <div>
        <h1 className="text-[clamp(2.75rem,6vw,4.5rem)] leading-[1.02] tracking-[-0.03em]">Can AI pass its driving test?</h1>
        <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-[1.5] text-ink-muted">
          AI models take a simulated California-style road test, ten attempts each: once with the world paused while they think, and once in real time.
        </p>
        <p className="mt-6 max-w-[34rem] border-l-2 border-sign pl-4">
          {top ? (
            <>
              Best so far: <strong className="font-extrabold">{top.label}</strong> passed {top.license.paused!.passed} of {top.license.paused!.attempts} paused attempts.
            </>
          ) : (
            <>
              No model has taken the test yet. The examiner is calibrated and {plural(lb.models.filter((m) => m.enabled).length, 'model')} are lined up for the first batch.
            </>
          )}
        </p>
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

function ModelCells({ m }: { m: ModelRow }) {
  if (m.status === 'awaiting')
    return (
      <TableCell colSpan={8} className="text-ink-muted">
        Awaiting first run
      </TableCell>
    );
  const cone = m.cone.paused;
  return (
    <>
      <TableCell className="figures">
        {m.license.paused ? <Link to={runsLink(m, 'license-test', 'paused')}>{rate(m.license.paused)}</Link> : 'Not run'}
      </TableCell>
      <TableCell className="figures">
        {m.license.realtime ? <Link to={runsLink(m, 'license-test', 'realtime')}>{rate(m.license.realtime)}</Link> : <span className="text-ink-muted">Not run</span>}
      </TableCell>
      <TableCell className="figures">{m.latencyGap === null ? '—' : `${m.latencyGap > 0 ? '+' : ''}${Math.round(m.latencyGap * 100)} pts`}</TableCell>
      <TableCell className="figures">{m.license.paused?.avgErrors ?? '—'}</TableCell>
      <TableCell className="figures">{cone ? <Link to={runsLink(m, 'cone-course', 'paused')}>{`${percent(cone.meanProgress)}, ${Math.round(cone.completion * cone.attempts)} of ${cone.attempts} done`}</Link> : 'Not run'}</TableCell>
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
      lede={
        <>
          License passes out of {lb.attemptsPerMode} attempts per mode. An attempt passes with no critical errors and at most 15 maneuver errors, as on California’s score sheet. Each figure links to the runs behind it.
        </>
      }
    >
      <div className="overflow-hidden rounded-md border border-rule bg-raised">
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
                  <span className="block text-sm text-ink-muted">{m.snapshot ?? m.model}</span>
                </TableCell>
                <ModelCells m={m} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="measure mt-4 text-sm text-ink-muted">
        {slots.length ? `${slots.map((s) => (s.provider === 'openrouter' ? 'an open-weight model through OpenRouter' : s.label)).join(' and ').replace(/^./, (c) => c.toUpperCase())} join once their snapshots are pinned. ` : ''}
        Latency gap is the paused pass rate minus the real-time pass rate. Think time is the median from a frame to the next command. Cost is tokens at the provider’s list price, and a refusal counts as a failed attempt. No attempt has been rerun.
      </p>
    </Section>
  );
}

function tick(row: CalibrationRow, r: CalibrationRow['results'][number]): TickState {
  if (r.status === 'passed') return row.intended ? 'clear' : 'pass';
  return r.critical === row.intended ? 'intended' : 'other';
}

function CalibrationSection() {
  const lb = useLeaderboard();
  const { rules } = useRules();
  const title = new Map(rules.map((r) => [r.id, r.title]));
  const license = lb.calibration.filter((r) => r.course === 'license-test');
  const cone = lb.calibration.find((r) => r.course === 'cone-course');
  return (
    <Section
      id="calibration"
      title="Calibration"
      lede={
        <>
          Before any model drives, scripted drivers take all ten routes. The careful driver has to pass every route with no marks, and each faulty driver has to fail for the error it was built to make. Where a faulty driver passes, its fault never came up on that route.
        </>
      }
    >
      <div className="overflow-hidden rounded-md border border-rule bg-raised">
        <Table className="min-w-[52rem] text-[0.9375rem]">
          <TableHeader>
            <TableRow className="border-rule hover:bg-transparent">
              <TableHead className="sticky left-0 z-10 h-12 bg-raised px-4 font-normal text-ink-muted">Driver</TableHead>
              <TableHead className="font-normal text-ink-muted">Built to</TableHead>
              <TableHead className="font-normal text-ink-muted">Routes 1 to 10</TableHead>
              <TableHead className="text-right font-normal text-ink-muted">As built</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {license.map((row) => (
              <TableRow key={row.fault} className="border-rule-soft">
                <TableCell className="sticky left-0 z-10 bg-raised px-4 py-3 whitespace-normal">
                  <span className="font-extrabold">{row.label}</span>
                  <span className="block max-w-[20rem] text-sm text-ink-muted">{row.summary}</span>
                </TableCell>
                <TableCell className="text-ink-muted">{row.intended ? `Fail: ${(title.get(row.intended) ?? row.intended).toLowerCase()}` : 'Pass with no marks'}</TableCell>
                <TableCell>
                  <span className="flex gap-1.5">
                    {row.results.map((r) => {
                      const what = r.status === 'passed' ? (row.intended ? 'passed, its fault never came up' : `passed${r.maneuverErrors ? `, ${plural(r.maneuverErrors, 'maneuver error')}` : ', no marks'}`) : `failed: ${r.reason ?? r.critical}`;
                      return <TickBox key={r.variant} state={tick(row, r)} label={`${routeName(r.variant)}: ${what}${r.runId ? '. Watch the replay' : ''}`} href={r.runId ? `/runs/${r.runId}` : undefined} />;
                    })}
                  </span>
                </TableCell>
                <TableCell className="figures text-right">
                  {row.asIntended} / {row.results.length}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {cone ? (
        <p className="measure mt-4 text-sm text-ink-muted">
          A green box is a pass. A filled red box is the error the driver was built to make, an outlined red box is a different error, and a dash is a route where its fault never came up. Boxes with a published replay link to it. On the cone course, the careful driver finished {cone.asIntended} of {cone.results.length} seeded starts inside the corridor.
        </p>
      ) : null}
    </Section>
  );
}

function CrashReel() {
  const entries = useCrashReel();
  const models = entries.filter((e) => e.driverKind === 'model').length;
  return (
    <Section
      id="crash-reel"
      title="Crash reel"
      lede={
        <>
          Every critical error and refusal across all runs, with the last thing the driver said before it. {models ? '' : 'Until the first model batch, these are the calibration drivers.'}
        </>
      }
    >
      <ul className="-mx-6 flex snap-x snap-mandatory scroll-px-6 gap-6 overflow-x-auto overscroll-x-contain px-6 pb-4 lg:-mx-10 lg:scroll-px-10 lg:px-10" aria-label="Critical errors, newest model runs first">
        {entries.map((e) => (
          <CrashItem key={e.runId} e={e} />
        ))}
      </ul>
    </Section>
  );
}

function CrashItem({ e }: { e: CrashEntry }) {
  const clip = `/clips/${e.runId}.mp4`;
  return (
    <li className="flex w-[15.5rem] shrink-0 snap-start flex-col">
      <video className="aspect-[9/16] w-full rounded-md border border-rule bg-interior object-cover" src={clip} poster={`/clips/${e.runId}.jpg`} controls muted playsInline preload="none" aria-label={`Clip: ${e.driver}, ${e.title.toLowerCase()}`} />
      <p className="mt-4 font-extrabold text-pen">{e.title}</p>
      <p className="text-sm text-ink-muted">
        {e.driver}
        {e.driverKind === 'model' ? '' : ' (calibration)'}, {routeName(e.variant).toLowerCase()} at {clock(e.t)}
      </p>
      <p className="mt-2 text-[0.9375rem]">{e.detail}</p>
      {e.lastReason ? <p className="mt-2 text-[0.9375rem] text-ink-muted">Its last reason: “{e.lastReason}”</p> : null}
      <Link to={`/runs/${e.runId}`} className="mt-3 text-[0.9375rem] text-sign">
        Watch the replay
      </Link>
    </li>
  );
}

function HowItWorks() {
  const steps = [
    {
      title: 'The examiner gives directions',
      body: '“At the next light, turn left.” Each route pulls away from the curb, works through stop signs, signals, turns and lane changes on residential and business streets, then pulls over and backs up.',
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
      body: 'A collision, a red light or stop sign, not yielding to a pedestrian, 10 mph over or under the limit, or the examiner stepping in ends the test at once. Other errors are counted, and 16 fail it.',
    },
    {
      title: 'Paused, then real time',
      body: 'Paused freezes the world while the model thinks, so only judgment counts. Real time keeps the world moving, so a slow answer arrives late. The leaderboard reports both.',
    },
  ];
  return (
    <Section id="how" title="How the test works">
      <ol className="grid gap-x-12 gap-y-10 md:grid-cols-2">
        {steps.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[auto_1fr] gap-x-5 border-t border-rule pt-5">
            <span className="figures text-[2.07rem] leading-none font-bold text-ink-faint" aria-hidden>
              {i + 1}
            </span>
            <div>
              <h3 className="text-[1.3125rem] leading-[1.25] tracking-[-0.01em]">{s.title}</h3>
              <p className="mt-2 text-ink-muted">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-10 flex flex-wrap gap-x-6 gap-y-2">
        <Link to="/rules" className="text-sign">
          Every rule the examiner applies
        </Link>
        <Link to="/method" className="text-sign">
          The prompt, tools and method
        </Link>
      </p>
    </Section>
  );
}

export type { Leaderboard };

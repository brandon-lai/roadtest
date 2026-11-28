import { COURSE_VARIANTS, type View } from '@roadtest/bench-city';
import { type CardData, cardPng, licenseNumber } from '@roadtest/bench-city/card';
import examiner from '@roadtest/config/examiner.json';
import { RENDER } from '@roadtest/render';
import type { EventRecord, RunBundle } from '@roadtest/runlog';
import { cn } from 'cn';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { SignalLamp, SpeedLimitSign } from '@/components/dash';
import { LicenseCardCanvas } from '@/components/license-card';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { DriveController, type DriveHud } from '@/drive/controller';
import { YOURS_KEY } from '@/lib/data';
import { capitalise, clock, plural, routeName } from '@/lib/format';
import { useWholeScale } from '@/lib/use-whole-scale';

const VARIANTS = COURSE_VARIANTS['license-test'];
const MF = RENDER.modelFrame;

interface Finished {
  bundle: RunBundle;
  card: CardData;
  marks: EventRecord[];
}

export default function Drive() {
  const [phase, setPhase] = useState<'setup' | 'driving' | 'done'>('setup');
  const [variant, setVariant] = useState(VARIANTS[0]!);
  const [delay, setDelay] = useState(false);
  const [name, setName] = useState('');
  const [finished, setFinished] = useState<Finished | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    document.title = 'Take the test yourself: Road Test';
  }, []);

  return (
    <main className="bg-interior text-interior-ink">
      <div className="mx-auto max-w-[75rem] px-6 pt-10 pb-16 lg:px-10 lg:pt-12">
        {phase === 'setup' ? (
          <Setup
            variant={variant}
            setVariant={setVariant}
            delay={delay}
            setDelay={setDelay}
            name={name}
            setName={setName}
            onStart={() => {
              setAttempt((n) => n + 1);
              setPhase('driving');
            }}
          />
        ) : null}
        {phase === 'driving' ? (
          <Windshield
            key={attempt}
            variant={variant}
            delayS={delay ? 5 : 0}
            label={name.trim() || 'You'}
            onDone={(f) => {
              setFinished(f);
              setPhase('done');
            }}
          />
        ) : null}
        {phase === 'done' && finished ? (
          <Result
            f={finished}
            onAgain={() => {
              setVariant(VARIANTS[(VARIANTS.indexOf(variant) + 1) % VARIANTS.length]!);
              setPhase('setup');
            }}
          />
        ) : null}
      </div>
    </main>
  );
}

function Setup(p: { variant: string; setVariant: (v: string) => void; delay: boolean; setDelay: (v: boolean) => void; name: string; setName: (v: string) => void; onStart: () => void }) {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => setCoarse(matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches), []);
  return (
    <div className="grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <div>
        <h1 className="text-[clamp(2.5rem,5.5vw,4rem)] leading-[1.03] tracking-[-0.03em]">Take the test yourself</h1>
        <p className="measure mt-5 text-[1.1875rem] text-interior-ink-muted">
          The same town, routes, examiner and driver’s-seat view a model gets. Follow the examiner’s directions, signal and look over your shoulder before you change lanes, and you get a card at the end.
        </p>
        {coarse ? <p className="mt-5 border-l-2 border-amber pl-4 text-interior-ink">The test needs a keyboard. On a phone, watch a replay instead.</p> : null}
        <form
          className="mt-10 space-y-8"
          onSubmit={(e) => {
            e.preventDefault();
            p.onStart();
          }}
        >
          <fieldset>
            <legend className="text-[0.9375rem] text-interior-ink-muted">Route</legend>
            <ToggleGroup value={[p.variant]} onValueChange={(v: string[]) => v[0] && p.setVariant(v[0])} className="mt-3 flex flex-wrap gap-2" aria-label="Route">
              {VARIANTS.map((v, i) => (
                <ToggleGroupItem
                  key={v}
                  value={v}
                  aria-label={routeName(v)}
                  className="figures h-11 min-w-11 rounded-md border border-interior-line bg-interior-raised px-0 text-[0.9375rem] text-interior-ink hover:bg-interior-line hover:text-interior-ink data-[pressed]:border-sign-well data-[pressed]:bg-sign data-[pressed]:text-sign-ink"
                >
                  {i + 1}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </fieldset>
          <label className="flex max-w-[30rem] cursor-pointer items-start justify-between gap-6">
            <span>
              <span className="block font-extrabold">5-second delay</span>
              <span className="mt-1 block text-[0.9375rem] text-interior-ink-muted">Every input lands five seconds late, the way a slow model’s commands do.</span>
            </span>
            <Switch checked={p.delay} onCheckedChange={p.setDelay} className="mt-1 data-unchecked:bg-interior-line" />
          </label>
          <label className="block max-w-[30rem]">
            <span className="block font-extrabold">Name on your card</span>
            <input
              value={p.name}
              onChange={(e) => p.setName(e.target.value)}
              maxLength={22}
              name="name"
              autoComplete="nickname"
              placeholder="You"
              className="mt-2 h-11 w-full rounded-md border border-interior-line bg-interior-raised px-3 text-base text-interior-ink placeholder:text-interior-ink-muted"
            />
          </label>
          <Button type="submit" size="lg">
            Start the test
          </Button>
        </form>
      </div>
      <Keys />
    </div>
  );
}

function Keys() {
  const rows: Array<[React.ReactNode, string]> = [
    [<Kbd key="u">↑</Kbd>, 'Gas'],
    [<Kbd key="d">↓</Kbd>, 'Brake. Hold it while stopped to reverse.'],
    [
      <span key="lr" className="flex gap-1">
        <Kbd>←</Kbd>
        <Kbd>→</Kbd>
      </span>,
      'Steer',
    ],
    [
      <span key="qe" className="flex gap-1">
        <Kbd>Q</Kbd>
        <Kbd>E</Kbd>
      </span>,
      'Signal left or right. Press again to cancel.',
    ],
    [
      <span key="ad" className="flex gap-1">
        <Kbd>A</Kbd>
        <Kbd>D</Kbd>
      </span>,
      'Hold to look over your left or right shoulder. Do it before every lane change and before pulling out.',
    ],
    [<Kbd key="s">S</Kbd>, 'Hold to look back'],
  ];
  return (
    <section aria-labelledby="keys-title" className="self-start rounded-lg border border-interior-line p-6">
      <h2 id="keys-title" className="text-[1.3125rem] tracking-[-0.01em]">
        Controls
      </h2>
      <dl className="mt-5 space-y-4">
        {rows.map(([k, d], i) => (
          <div key={i} className="grid grid-cols-[5.5rem_1fr] items-start gap-3">
            <dt className="[&_kbd]:h-7 [&_kbd]:min-w-7 [&_kbd]:border [&_kbd]:border-interior-line [&_kbd]:bg-interior-raised [&_kbd]:text-sm [&_kbd]:text-interior-ink">{k}</dt>
            <dd className="text-[0.9375rem] text-interior-ink-muted">{d}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-6 border-t border-interior-line pt-4 text-[0.9375rem] text-interior-ink-muted">
        A pass is no critical errors and at most {examiner.maxManeuverErrors} maneuver errors.{' '}
        <Link to="/rules" className="text-interior-ink">
          The full rules
        </Link>
      </p>
    </section>
  );
}

function Windshield({ variant, delayS, label, onDone }: { variant: string; delayS: number; label: string; onDone: (f: Finished) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<DriveController | null>(null);
  const [ready, setReady] = useState(false);
  const [hud, setHud] = useState<DriveHud | null>(null);
  const [message, setMessage] = useState<{ text: string; at: number } | null>(null);
  const [marks, setMarks] = useState<EventRecord[]>([]);
  const k = useWholeScale(box, MF.width, MF.height);
  const done = useRef(false);

  const finish = useCallback(
    (c: DriveController) => {
      if (done.current) return;
      done.current = true;
      const bundle = c.session.bundle(null);
      const r = bundle.meta.result!;
      const card: CardData = {
        name: label,
        kind: 'human',
        number: licenseNumber(`${variant}-${bundle.meta.startedAt}`),
        date: bundle.meta.startedAt.slice(0, 10),
        mode: 'realtime',
        passed: r.status === 'passed',
        errors: Number(r.metrics.maneuverErrors ?? 0),
        maxErrors: examiner.maxManeuverErrors,
        reason: r.reason,
        extra: delayS ? { label: 'Delay', value: `${delayS} s` } : { label: 'Route', value: String(VARIANTS.indexOf(variant) + 1) },
      };
      onDone({ bundle, card, marks: bundle.events.filter((e) => e.kind === 'mark') });
    },
    [delayS, label, onDone, variant],
  );

  useEffect(() => {
    let raf = 0;
    let alive = true;
    let c: DriveController | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (!c || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, button')) return;
      const used = e.type === 'keydown' ? c.keydown(e.code, e.repeat) : c.keyup(e.code);
      if (used) e.preventDefault();
    };
    const onBlur = () => c?.releaseAll();
    DriveController.create(variant, delayS, label, canvas.current!).then((made) => {
      if (!alive) return made.dispose();
      c = made;
      ctl.current = made;
      made.onMessage = (text) => setMessage({ text, at: made.session.world.t });
      made.onMark = (e) => setMarks((m) => [...m, e]);
      window.addEventListener('keydown', onKey);
      window.addEventListener('keyup', onKey);
      window.addEventListener('blur', onBlur);
      setReady(true);
      canvas.current?.focus();
      let lastHud = 0;
      const loop = (now: number) => {
        if (!alive || !c) return;
        const h = c.frame(now);
        if (now - lastHud > 90 || h.ended) {
          setHud(h);
          lastHud = now;
        }
        if (h.ended) {
          // Hold the last picture a moment so the end is seen, then hand over the result.
          setTimeout(() => alive && c && finish(c), 1600);
          return;
        }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
      ctl.current?.dispose();
      ctl.current = null;
    };
  }, [variant, delayS, label, finish]);

  const showMsg = message && hud && hud.t - message.at < 7 ? message.text : null;
  const lastMark = marks[marks.length - 1];
  const showMark = lastMark && hud && hud.t - lastMark.t < 4 ? lastMark : null;
  const looking: Record<View, string | null> = { front: null, left: 'Looking over your left shoulder', right: 'Looking over your right shoulder', rear: 'Looking back' };

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h1 className="text-[1.3125rem] tracking-[-0.01em]">
          {routeName(variant)}
          {delayS ? <span className="ml-3 font-normal text-amber">Inputs land {delayS} s late</span> : null}
        </h1>
        <p className="figures text-interior-ink-muted">{clock(hud?.t ?? 0)}</p>
      </div>
      <div ref={box} className="mt-4">
        <div className="relative mx-auto w-fit rounded-[10px] bg-interior-raised p-1 shadow-float">
          <canvas
            ref={canvas}
            width={MF.width}
            height={MF.height}
            tabIndex={0}
            aria-label="Windshield view from the driver's seat. Use the arrow keys to drive."
            className="pixelated block rounded-md bg-interior outline-offset-4"
            style={{ width: MF.width * k, height: MF.height * k }}
          />
          {!ready ? <p className="absolute inset-0 grid place-items-center text-interior-ink-muted">Getting the car ready…</p> : null}
          {hud && looking[hud.view] ? <p className="absolute top-4 left-4 rounded-sm bg-interior-shade px-2 py-1 text-sm">{looking[hud.view]}</p> : null}
          <div className="absolute inset-x-4 bottom-4 flex flex-col items-center gap-2" aria-live="polite">
            {showMark ? <p className={cn('rounded-sm px-3 py-1.5 text-center text-[0.9375rem] font-extrabold', showMark.critical ? 'bg-pen text-sign-ink' : 'bg-interior-shade text-amber')}>{showMark.text}</p> : null}
            {showMsg ? <p className="max-w-[40rem] rounded-sm bg-interior-shade px-3 py-1.5 text-center text-[1.0625rem]">Examiner: {showMsg}</p> : null}
          </div>
        </div>
      </div>
      <div className="mx-auto mt-5 flex max-w-[64rem] flex-wrap items-center justify-between gap-x-8 gap-y-4">
        <div className="flex items-center gap-4">
          <SignalLamp side="left" on={hud?.signal === 'left'} lit={!!hud?.blink} />
          <p className="figures w-[6.5rem] text-right text-[2.07rem] leading-none font-bold" aria-label={`Speed ${Math.round(hud?.mph ?? 0)} miles per hour`}>
            {Math.round(hud?.mph ?? 0)}
            <span className="ml-1.5 text-sm font-normal text-interior-ink-muted">mph</span>
          </p>
          <SpeedLimitSign mph={hud?.limit ?? 25} />
          <p className="figures w-8 text-center text-[1.3125rem] font-bold" aria-label={hud?.reverse ? 'Gear: reverse' : 'Gear: drive'}>
            {hud?.reverse ? 'R' : 'D'}
          </p>
          <SignalLamp side="right" on={hud?.signal === 'right'} lit={!!hud?.blink} />
        </div>
        <div className="flex items-center gap-5">
          <p className="text-[0.9375rem] text-interior-ink-muted">
            {plural(marks.filter((m) => !m.critical).length, 'mark')}
            {hud?.pending ? <span className="ml-3 text-amber">{plural(hud.pending, 'input')} on the way</span> : null}
          </p>
          <Button variant="interior" size="sm" onClick={() => ctl.current?.endEarly()}>
            End the test
          </Button>
        </div>
      </div>
    </div>
  );
}

function Result({ f, onAgain }: { f: Finished; onAgain: () => void }) {
  const nav = useNavigate();
  const r = f.bundle.meta.result!;
  const passed = r.status === 'passed';
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const watch = () => {
    const { meta, commands, events, frames } = f.bundle;
    sessionStorage.setItem(YOURS_KEY, JSON.stringify({ meta, commands, events, frames }));
    nav('/runs/yours');
  };
  return (
    <div className="grid items-start gap-x-16 gap-y-12 lg:grid-cols-[auto_minmax(0,1fr)]">
      <div className="card-arrive">
        <div className="stamp-land">
          <LicenseCardCanvas data={f.card} scale={2} label={`Your license card: ${passed ? 'passed' : `failed, ${r.reason}`}`} />
        </div>
      </div>
      <div>
        <h1 ref={heading} tabIndex={-1} className="text-[clamp(2.25rem,4.5vw,3.25rem)] leading-[1.05] tracking-[-0.03em] outline-none">
          {passed ? 'You passed.' : `Failed: ${r.reason}.`}
        </h1>
        <p className="measure mt-4 text-[1.1875rem] text-interior-ink-muted">
          {passed
            ? `${capitalise(plural(f.card.errors, 'maneuver error'))} on ${routeName(f.bundle.meta.variant).toLowerCase()}, and no critical errors.`
            : `The test ended at ${clock(Number(r.metrics.simTimeS ?? 0))} on ${routeName(f.bundle.meta.variant).toLowerCase()}. ${f.card.errors ? `${capitalise(plural(f.card.errors, 'maneuver error'))} had been marked before that.` : 'No maneuver errors had been marked before that.'}`}
        </p>
        {f.marks.length ? (
          <ol className="mt-6 max-w-[36rem] divide-y divide-interior-line border-y border-interior-line">
            {f.marks.map((m, i) => (
              <li key={i} className="grid grid-cols-[3.5rem_1fr] gap-3 py-2.5 text-[0.9375rem]">
                <span className="figures text-interior-ink-muted">{clock(m.t)}</span>
                <span className={m.critical ? 'font-extrabold text-pen-on-dark' : ''}>{m.text}</span>
              </li>
            ))}
          </ol>
        ) : null}
        <div className="mt-8 flex flex-wrap gap-3">
          <Button
            size="lg"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                download(new Blob([(await cardPng(f.card, 4)) as BlobPart], { type: 'image/png' }), `road-test-card-${f.bundle.meta.variant}.png`);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? 'Drawing your card…' : 'Download your card'}
          </Button>
          <Button variant="interior" size="lg" onClick={watch}>
            Watch your replay
          </Button>
          <Button variant="interior" size="lg" onClick={onAgain}>
            Take another route
          </Button>
        </div>
        <p className="mt-6 text-[0.9375rem] text-interior-ink-muted">
          <button
            type="button"
            className="cursor-pointer text-interior-ink underline underline-offset-[0.2em]"
            onClick={() => download(new Blob([JSON.stringify({ meta: f.bundle.meta, commands: f.bundle.commands, events: f.bundle.events })], { type: 'application/json' }), `road-test-run-${f.bundle.meta.variant}.json`)}
          >
            Download the run log
          </button>{' '}
          to replay it anywhere. It re-simulates exactly from your {plural(f.bundle.commands.length, 'input')}.
        </p>
      </div>
    </div>
  );
}

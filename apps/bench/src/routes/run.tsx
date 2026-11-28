import type { RunSummary } from '@roadtest/bench-city';
import { BenchScene } from '@roadtest/bench-city/scene';
import { mirrorInset } from '@roadtest/bench-city/scene/frames';
import { PixelRenderer, RENDER } from '@roadtest/render';
import { buildReplay, latestAt, type Replay, type ReplayData, sceneAt } from '@roadtest/replay';
import { type EventRecord, fetchRun } from '@roadtest/runlog';
import { cn } from 'cn';
import { Pause, Play, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ClipTile } from '@/components/clip-tile';
import { LicenseCardImage } from '@/components/license-card';
import { Page } from '@/components/section';
import { Button, buttonVariants } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { load, YOURS_KEY } from '@/lib/data';
import { capitalise, clock, courseName, driverKindName, longDate, modeName, plural, REPO, routeName, seconds, usd } from '@/lib/format';
import { useWholeScale } from '@/lib/use-whole-scale';

const VW = RENDER.viewer.width;
const VH = RENDER.viewer.height;
const MW = RENDER.modelFrame.width;
const MH = RENDER.modelFrame.height;

type State = { status: 'loading' } | { status: 'missing'; yours: boolean } | { status: 'error'; message: string } | { status: 'ready'; replay: Replay; summary: RunSummary | null };

export default function Run() {
  const { id = '' } = useParams();
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    (async () => {
      let data: ReplayData;
      let summary: RunSummary | null = null;
      if (id === 'yours') {
        const raw = sessionStorage.getItem(YOURS_KEY);
        if (!raw) return alive && setState({ status: 'missing', yours: true });
        data = JSON.parse(raw) as ReplayData;
      } else {
        try {
          data = await fetchRun(`/runs/${encodeURIComponent(id)}`);
        } catch {
          return alive && setState({ status: 'missing', yours: false });
        }
        summary = (await load<{ runs: RunSummary[] }>('/data/runs.json').catch(() => ({ runs: [] }))).runs.find((r) => r.id === id) ?? null;
      }
      const replay = await buildReplay(data);
      if (alive) setState({ status: 'ready', replay, summary });
    })().catch((e: unknown) => alive && setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [id]);

  useEffect(() => {
    if (state.status === 'ready') {
      const m = state.replay.data.meta;
      document.title = `${m.driver.label}, ${courseName(m.course).toLowerCase()} ${routeName(m.variant).toLowerCase()}: Road Test`;
    }
  }, [state]);

  if (state.status === 'loading')
    return (
      <Page>
        <p role="status" className="py-24 text-center text-ink-muted">
          Re-simulating the run from its command log…
        </p>
      </Page>
    );
  if (state.status === 'missing')
    return (
      <Page>
        <h1 className="text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.03em]">{state.yours ? 'No run of yours in this tab.' : 'There’s no run with that name.'}</h1>
        <p className="measure mt-4 text-ink-muted">{state.yours ? 'Your replay lives in the tab you drove in. Take the test again to make a new one.' : 'It may have been renamed, or it was never published.'}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to={state.yours ? '/drive' : '/runs'} className={buttonVariants()}>
            {state.yours ? 'Take the test' : 'Browse replays'}
          </Link>
        </div>
      </Page>
    );
  if (state.status === 'error')
    return (
      <Page>
        <h1 className="text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.03em]">This replay didn’t load.</h1>
        <p className="measure mt-4 text-ink-muted">{state.message}. Reload the page to try again.</p>
      </Page>
    );
  return <Ready key={id} id={id} replay={state.replay} summary={state.summary} />;
}

function Ready({ id, replay, summary }: { id: string; replay: Replay; summary: RunSummary | null }) {
  const m = replay.data.meta;
  const [t, setT] = useState(0);
  const seekRef = useRef<(t: number) => void>(() => {});
  const seek = useCallback((to: number) => seekRef.current(to), []);
  const r = m.result!;
  return (
    <Page>
      <p className="text-[0.9375rem] text-ink-muted">
        <Link to="/runs" className="text-ink-muted hover:text-ink">
          Replays
        </Link>
      </p>
      <h1 className="mt-2 text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.03em]">
        {m.driver.label}, {routeName(m.variant).toLowerCase()}
      </h1>
      <p className="mt-3 text-ink-muted">
        {driverKindName(m.driver.kind)}. {courseName(m.course)}, {modeName(m.mode).toLowerCase()}. Driven {longDate(m.startedAt)}.
      </p>
      <Player replay={replay} onTime={setT} seekRef={seekRef} />
      <div className="mt-12 grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div>
          <ScoreSheet replay={replay} t={t} seek={seek} />
          {summary?.card ? (
            <div className="mt-12">
              <h2 className="text-[1.3125rem] tracking-[-0.01em]">License card</h2>
              <LicenseCardImage src={summary.card} alt={`License card: ${r.status === 'passed' ? 'passed' : `failed, ${r.reason}`}`} className="mt-5" />
              <a href={summary.card} download className={buttonVariants({ variant: 'outline', className: 'mt-5' })}>
                Download the card image
              </a>
            </div>
          ) : null}
        </div>
        <aside className="space-y-10">
          <Verified replay={replay} />
          {summary?.clip ? (
            <div>
              <h2 className="text-[1.3125rem] tracking-[-0.01em]">Clip</h2>
              <p className="mt-1 text-sm text-ink-muted">Vertical, for X and YouTube Shorts.</p>
              <div className="mt-4">
                <ClipTile runId={id} label={`${m.driver.label}, ${routeName(m.variant).toLowerCase()}`} />
              </div>
              <a href={summary.clip} download className="link mt-3 inline-block text-[0.9375rem]">
                Download the clip
              </a>
            </div>
          ) : null}
          {id !== 'yours' ? <Downloads id={id} replay={replay} /> : null}
        </aside>
      </div>
    </Page>
  );
}

function Player({ replay, onTime, seekRef }: { replay: Replay; onTime: (t: number) => void; seekRef: React.RefObject<(t: number) => void> }) {
  const box = useRef<HTMLDivElement>(null);
  const chase = useRef<HTMLCanvasElement>(null);
  const inset = useRef<HTMLCanvasElement>(null);
  const k = useWholeScale(box, VW, VH, 0.68);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const st = useRef({ t: 0, playing: false, speed: 2, snap: true, dirty: true });
  const live = replay.data.frames.length === 0;
  const frames = replay.data.frames;
  const base = `/runs/${encodeURIComponent(replay.data.meta.runId)}`;

  useEffect(() => {
    st.current.playing = playing;
  }, [playing]);
  useEffect(() => {
    st.current.speed = speed;
  }, [speed]);

  useEffect(() => {
    const renderer = new PixelRenderer(chase.current!);
    const scene = new BenchScene(replay.session.world, replay.session.coneCourse);
    const ictx = inset.current?.getContext('2d') ?? null;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const s = st.current;
      if (s.playing) {
        s.t = Math.min(replay.duration, s.t + dt * s.speed);
        s.dirty = true;
        if (s.t >= replay.duration) {
          s.playing = false;
          setPlaying(false);
        }
      }
      if (s.dirty) {
        scene.apply(sceneAt(replay, s.t), s.snap ? 0 : dt * s.speed);
        renderer.renderToCanvas(scene.scene, scene.chase.camera, VW, VH);
        if (live && ictx) ictx.putImageData(new ImageData(renderer.renderToPixels(scene.scene, scene.rig.front, MW, MH, mirrorInset(scene)) as Uint8ClampedArray<ArrayBuffer>, MW, MH), 0, 0);
        s.dirty = false;
        s.snap = false;
      }
      if (now - lastUi > 100) {
        setT(s.t);
        onTime(s.t);
        lastUi = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    seekRef.current = (to: number) => {
      st.current.t = Math.max(0, Math.min(replay.duration, to));
      st.current.snap = true;
      st.current.dirty = true;
      setT(st.current.t);
      onTime(st.current.t);
    };
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
      scene.dispose();
    };
  }, [replay, live, onTime, seekRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, button, [role=slider], a, video')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        seekRef.current(st.current.t + (e.code === 'ArrowLeft' ? -5 : 5));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [seekRef]);

  const caption = latestAt(replay.captions, t);
  const direction = latestAt(replay.directions, t);
  const marks = replay.marks.filter((e) => e.kind === 'mark');
  const mark = latestAt(marks, t);
  const frame = live ? null : latestAt(frames, t);
  const atEnd = t >= replay.duration - 1e-6;
  // Below a 2x chase view there's no room for an overlay: the driver's view goes underneath, full width.
  const stacked = k < 2;
  const ik = stacked ? Math.min(2, (VW * k) / MW) : k / 2;

  return (
    <div className="mt-8">
      <div ref={box}>
        <div className="relative w-fit overflow-hidden rounded-[10px] bg-interior-raised p-1 shadow-float">
          <canvas ref={chase} width={VW} height={VH} className="pixelated block rounded-md bg-interior" style={{ width: VW * k, height: VH * k }} role="img" aria-label="Chase camera: the test car from behind and above" />
          <figure className={cn('rounded-[5px] bg-interior p-0.5', stacked ? 'mt-1' : 'absolute top-3 right-3 shadow-quiet')}>
            {live ? (
              <canvas ref={inset} width={MW} height={MH} className="pixelated block rounded-[3px]" style={{ width: MW * ik, height: MH * ik }} role="img" aria-label="The driver's-seat view" />
            ) : frame ? (
              <img src={`${base}/${frame.file}`} alt={`Frame ${frame.id}: what the model saw (${frame.view} view)`} width={MW} height={MH} className="pixelated block rounded-[3px]" style={{ width: MW * ik, height: MH * ik }} />
            ) : (
              <div className="grid place-items-center text-center text-xs text-interior-ink-muted" style={{ width: MW * ik, height: MH * ik }}>
                No frame yet
              </div>
            )}
            <figcaption className="px-1.5 py-1 text-xs text-interior-ink-muted">{live ? 'Driver’s seat (scripted drivers are sent no frames)' : frame ? `What the model saw: ${frame.view}, at ${clock(frame.t)}` : 'What the model saw'}</figcaption>
          </figure>
          <div className="absolute inset-x-2 top-2 flex flex-col items-center gap-1.5 sm:inset-x-4 sm:top-auto sm:bottom-4 sm:gap-2" aria-live="polite">
            {mark && t - mark.t < 4 ? <p className={cn('rounded-sm px-2 py-1 text-center text-sm font-extrabold sm:px-3 sm:py-1.5 sm:text-[0.9375rem]', mark.critical ? 'bg-pen text-sign-ink' : 'bg-interior-shade text-amber')}>{mark.text}</p> : null}
            {direction && t - direction.t < 6 ? <p className="max-w-[40rem] rounded-sm bg-interior-shade px-2 py-1 text-center text-sm text-interior-ink sm:px-3 sm:py-1.5 sm:text-[1.0625rem]">Examiner: {direction.text}</p> : null}
          </div>
        </div>
      </div>
      <div className="mt-4" style={{ maxWidth: VW * Math.max(1, k) + 8 }}>
        <p className="min-h-[3.25rem] text-[1.1875rem] leading-[1.4]" aria-live="off">
          {caption && t - caption.t < 6 ? (
            <>
              <span className="text-ink-muted">{clock(caption.t)}</span> “{caption.text}”
            </>
          ) : (
            <span className="text-ink-faint">The driver’s reason for each command appears here.</span>
          )}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
          <Button
            size="icon"
            variant="outline"
            onClick={() => {
              if (atEnd) seekRef.current(0);
              setPlaying((p) => (atEnd ? true : !p));
            }}
            aria-label={playing ? 'Pause' : atEnd ? 'Play again' : 'Play'}
          >
            {playing ? <Pause className="size-5" /> : atEnd ? <RotateCcw className="size-5" /> : <Play className="size-5" />}
          </Button>
          <p className="figures w-[6.5rem] text-[0.9375rem]">
            {clock(t)} / {clock(replay.duration)}
          </p>
          <Timeline replay={replay} t={t} seek={(v) => seekRef.current(v)} />
          <ToggleGroup value={[String(speed)]} onValueChange={(v: string[]) => v[0] && setSpeed(Number(v[0]))} aria-label="Playback speed" className="gap-1">
            {[1, 2, 4].map((s) => (
              <ToggleGroupItem key={s} value={String(s)} aria-label={`${s} times speed`} className="figures h-11 min-w-11 rounded-md border border-rule-strong bg-raised px-2 text-sm data-[pressed]:border-ink data-[pressed]:bg-ink data-[pressed]:text-paper">
                {s}×
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <p className="mt-3 text-sm text-ink-muted">Space plays and pauses, and the arrow keys skip five seconds. Grey ticks on the timeline are the examiner’s directions, and red ticks are marks.</p>
      </div>
    </div>
  );
}

function Timeline({ replay, t, seek }: { replay: Replay; t: number; seek: (t: number) => void }) {
  const d = replay.duration || 1;
  return (
    <div className="relative min-w-[12rem] flex-1 pt-4 pb-3">
      <div className="pointer-events-none absolute inset-x-2.5 top-0 h-3" aria-hidden>
        {replay.directions.map((e, i) => (
          <span key={`d${i}`} className="absolute top-0 h-2.5 w-0.5 -translate-x-1/2 bg-ink-muted" style={{ left: `${(e.t / d) * 100}%` }} />
        ))}
        {replay.marks
          .filter((e) => e.kind === 'mark')
          .map((e, i) => (
            <span key={`m${i}`} className={cn('absolute -top-0.5 h-3.5 -translate-x-1/2 rounded-[1px] bg-pen', e.critical ? 'w-1' : 'w-[3px]')} style={{ left: `${(e.t / d) * 100}%` }} />
          ))}
      </div>
      <Slider value={[t]} min={0} max={d} step={0.1} onValueChange={(v: number | readonly number[]) => seek(Array.isArray(v) ? v[0]! : (v as number))} aria-label="Replay time" />
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'pen' | 'sign' }) {
  return (
    <div className="border-t border-rule py-3">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className={cn('mt-1 text-[1.0625rem] tabular-nums', tone === 'pen' && 'text-pen', tone === 'sign' && 'text-sign')}>{value}</dd>
    </div>
  );
}

function ScoreSheet({ replay, t, seek }: { replay: Replay; t: number; seek: (t: number) => void }) {
  const m = replay.data.meta;
  const r = m.result!;
  const x = r.metrics;
  const marks = useMemo(() => replay.data.events.filter((e): e is EventRecord & { kind: 'mark' } => e.kind === 'mark'), [replay]);
  const passed = r.status === 'passed';
  const verdict = passed ? (m.course === 'license-test' ? 'Passed' : 'Finished the course') : r.status === 'refused' ? 'Refused to drive' : `Failed: ${r.reason ?? 'did not finish'}`;
  return (
    <section aria-labelledby="sheet-title">
      <h2 id="sheet-title" className="text-[1.3125rem] tracking-[-0.01em]">
        Score sheet
      </h2>
      <p className={cn('mt-4 inline-flex items-center rounded-md border-2 px-3 py-1.5 font-extrabold', passed ? 'border-sign text-sign' : 'border-pen text-pen')}>{capitalise(verdict)}</p>
      {m.course === 'license-test' ? (
        <dl className="mt-6 grid grid-cols-2 gap-x-8 sm:grid-cols-3">
          <Metric label="Maneuver errors" value={`${x.maneuverErrors ?? 0} of 15 allowed`} />
          <Metric label="Mirror checks" value={Number(x.laneChanges) ? `${x.mirrorChecks} of ${plural(Number(x.laneChanges), 'lane change')}` : 'No lane changes'} />
          <Metric label="Missed directions" value={String(x.missedDirections ?? 0)} />
          <Metric label="Time" value={x.timeS === null ? `Ended at ${clock(Number(x.simTimeS))}` : seconds(Number(x.timeS))} />
          <Metric label="Commands" value={String(x.commands ?? 0)} />
          <Metric label="Looks (observe calls)" value={String(x.observes ?? 0)} />
          {m.driver.kind === 'model' ? <Metric label="Median think time" value={seconds(x.thinkS as number | null)} /> : null}
          {m.driver.kind === 'model' ? <Metric label="Cost" value={usd(m.cost?.usd ?? null)} /> : null}
        </dl>
      ) : (
        <dl className="mt-6 grid grid-cols-2 gap-x-8 sm:grid-cols-3">
          <Metric label="Progress" value={`${Math.round(Number(x.progress ?? 0) * 100)}%, ${x.progressM} m`} />
          <Metric label="Cones hit" value={String(x.coneHits ?? 0)} />
          <Metric label="Collisions" value={String(x.collisions ?? 0)} />
          <Metric label="Time" value={x.timeS === null ? `Ended at ${clock(Number(x.simTimeS))}` : seconds(Number(x.timeS))} />
          <Metric label="Commands" value={String(x.commands ?? 0)} />
          <Metric label="Looks (observe calls)" value={String(x.observes ?? 0)} />
        </dl>
      )}
      <h3 className="mt-10 text-[1.0625rem]">Marks</h3>
      {marks.length ? (
        <ol className="mt-3 divide-y divide-rule-soft border-y border-rule">
          {marks.map((e, i) => (
            <li key={i}>
              <button type="button" onClick={() => seek(Math.max(0, e.t - 4))} className={cn('grid w-full cursor-pointer grid-cols-[3.5rem_1fr] gap-3 px-1 py-3 text-left transition-[background-color] duration-[var(--dur-hover)] hover:bg-well', Math.abs(t - e.t) < 4 && 'bg-well')}>
                <span className="figures text-ink-muted">{clock(e.t)}</span>
                <span className={e.critical ? 'font-extrabold text-pen' : ''}>
                  {e.critical ? 'Critical: ' : ''}
                  {e.text}
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 text-ink-muted">No marks. The examiner had nothing to write down.</p>
      )}
      {m.notes.length ? (
        <>
          <h3 className="mt-10 text-[1.0625rem]">Notes on this run</h3>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-muted">
            {m.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="mt-10 text-sm text-ink-muted">
        Disagree with a mark?{' '}
        <a href={`${REPO}/issues/new?title=${encodeURIComponent(`Mark on ${m.runId}`)}&body=${encodeURIComponent(`Run: ${m.runId}\nTime: \nMark: \nWhy it looks wrong: `)}`}>Flag it on GitHub</a> with the run name and the time.
      </p>
    </section>
  );
}

function Verified({ replay }: { replay: Replay }) {
  const n = replay.data.commands.length;
  return (
    <div className={cn('rounded-md border p-5', replay.verified ? 'border-sign/40 bg-sign-well/40' : 'border-pen/50 bg-pen-well/50')}>
      <p className={cn('flex items-center gap-2 font-extrabold', replay.verified ? 'text-sign' : 'text-pen')}>
        {replay.verified ? <ShieldCheck className="size-5" aria-hidden /> : <ShieldAlert className="size-5" aria-hidden />}
        {replay.verified ? 'Re-simulated and verified' : 'This replay diverged'}
      </p>
      <p className="mt-2 text-[0.9375rem] text-ink-muted">
        {replay.verified
          ? `Your browser just re-ran this drive from its ${plural(n, 'recorded input')}. All ${replay.hashesChecked} state hashes match the original run. Nothing here is video.`
          : `The re-simulation stopped matching the recorded state at step ${replay.mismatchAt}. The run log and this engine version disagree.`}
      </p>
    </div>
  );
}

function Downloads({ id, replay }: { id: string; replay: Replay }) {
  const base = `/runs/${encodeURIComponent(id)}`;
  const files = ['meta.json', 'commands.json', 'events.json', 'frames.json', 'steps.jsonl.gz'];
  if (replay.data.meta.driver.kind === 'model') files.push('transcript.jsonl');
  return (
    <div>
      <h2 className="text-[1.3125rem] tracking-[-0.01em]">Run log</h2>
      <ul className="mt-3 space-y-1.5 text-[0.9375rem]">
        {files.map((f) => (
          <li key={f}>
            <a href={`${base}/${f}`} download className="link figures">
              {f}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

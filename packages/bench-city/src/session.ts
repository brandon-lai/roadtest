/**
 * A benchmark session: one attempt at one course by one driver.
 *
 * Every input — a model's tool call, a keyboard frame, a scripted driver's
 * command, a replay — goes through `apply()`, stamped with the sim step it
 * takes effect at. That single path is what makes a replay reproduce a run.
 *
 * Paused mode: the sim advances only inside set_motion and stop_now, until the
 * command expires, the examiner speaks, or the attempt ends. Real-time mode:
 * the sim advances on the wall clock (`tickRealtime`) and tool calls land on
 * whatever step the world has reached.
 */
import bench from '@roadtest/config/bench.json';
import cityConfig from '@roadtest/config/cities/midtown.json';
import examinerConfig from '@roadtest/config/examiner.json';
import conePrompt from '@roadtest/config/prompts/cone-v1.json';
import licensePrompt from '@roadtest/config/prompts/license-v1.json';
import type { ToolSpec } from '@roadtest/harness/types';
import {
  type CommandRecord,
  type DriverInfo,
  type EventRecord,
  type FrameRecord,
  type Mode,
  RUNLOG_VERSION,
  type RunBundle,
  type RunCost,
  type RunMeta,
  type RunResult,
  type StepLine,
  stepLine,
  type TranscriptRecord,
} from '@roadtest/runlog';
import { dtan, ENGINE_VERSION, HASH_EVERY, PI, Rng, STEP_HZ, toMph, toMps } from '@roadtest/sim';
import { minTurnRadius, TEST_CAR, type CarSpec } from '@roadtest/vehicles';
import { buildCity, type City, type CityConfig } from './city';
import { buildCentreline, CONE_COURSE, type ConeCourse, coneStart, populateConeWorld } from './courses/cone';
import { ConeJudge } from './examiner/cone';
import { LicenseExaminer, type View } from './examiner/license';
import { LICENSE_VARIANTS, planRoute, populateLicenseWorld, startPose } from './license-route';
import { BenchWorld, type Signal } from './world';

export type CourseId = 'license-test' | 'cone-course';
export type { View };

export const COURSE_VARIANTS: Record<CourseId, string[]> = {
  'license-test': LICENSE_VARIANTS.map((v) => v.id),
  'cone-course': CONE_COURSE.variants.map((_, i) => `cone-${String(i + 1).padStart(2, '0')}`),
};

export const VIEWS: readonly View[] = ['front', 'left', 'right', 'rear'];

export interface Frame {
  base64: string;
  width: number;
  height: number;
}

/** Renders what the driver sees. Set by browser hosts; Node tests run without one. */
export interface FrameSource {
  frame(session: BenchSession, view: View): Promise<Frame>;
}

export interface SessionOptions {
  course: CourseId;
  variant: string;
  mode: Mode;
  driver: DriverInfo;
  runId?: string;
  startedAt?: string;
}

export interface ToolReply {
  text: string;
  image?: Frame & { frameId: string };
  isError?: boolean;
}

let cityCache: City | null = null;
export function getCity(): City {
  cityCache ??= buildCity(cityConfig as unknown as CityConfig);
  return cityCache;
}

interface Active {
  index: number;
  tool: 'set_motion' | 'stop_now';
  endStep: number;
  steer: number;
  reverse: boolean;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

function fill(template: { lines: string[] }, values: Record<string, string | number>): string {
  return template.lines.join('\n').replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values[k] ?? `{{${k}}}`));
}

export class BenchSession {
  readonly world: BenchWorld;
  readonly judge: LicenseExaminer | ConeJudge;
  readonly course: CourseId;
  readonly variant: string;
  readonly seed: number;
  readonly mode: Mode;
  readonly driver: DriverInfo;
  readonly runId: string;
  readonly startedAt: string;
  readonly promptVersion: string;
  readonly coneCourse?: ConeCourse;
  readonly commands: CommandRecord[] = [];
  readonly steps: StepLine[] = [];
  readonly frames: FrameRecord[] = [];
  readonly frameData = new Map<string, string>();
  readonly hashes: Array<[number, string]> = [];
  readonly captions: EventRecord[] = [];
  readonly transcript: TranscriptRecord[] = [];
  frameSource: FrameSource | null = null;
  /** Record a step summary for every step (off for fast batch replays). */
  recordSteps = true;
  active: Active | null = null;
  lastView: View = 'front';
  private notes: string[] = [];
  private stopReason: { status: RunResult['status']; reason: string } | null = null;
  private rtStart = 0;
  private rtSteps = 0;

  private constructor(opts: SessionOptions, world: BenchWorld, judge: LicenseExaminer | ConeJudge, seed: number, cone?: ConeCourse) {
    this.course = opts.course;
    this.variant = opts.variant;
    this.mode = opts.mode;
    this.driver = opts.driver;
    this.world = world;
    this.judge = judge;
    this.seed = seed;
    this.coneCourse = cone;
    this.startedAt = opts.startedAt ?? new Date().toISOString();
    this.runId = opts.runId ?? `${opts.variant}-${opts.mode}`;
    this.promptVersion = bench.promptVersion[opts.course];
  }

  static async create(opts: SessionOptions): Promise<BenchSession> {
    const spec: CarSpec = TEST_CAR;
    if (opts.course === 'license-test') {
      const cfg = LICENSE_VARIANTS.find((v) => v.id === opts.variant);
      if (!cfg) throw new Error(`Unknown license test variant ${opts.variant}`);
      const city = getCity();
      const route = planRoute(city, cfg);
      const world = await BenchWorld.create({
        seed: cfg.seed,
        city,
        egoStart: startPose(city, cfg),
        egoSpec: spec,
        signalShift: new Rng(cfg.seed ^ 0x5a5a).range(0, city.signalCycle),
      });
      const encounters = populateLicenseWorld(world, route, cfg, spec);
      const judge = new LicenseExaminer(world, route, encounters, cfg.pullOverAt);
      const s = new BenchSession(opts, world, judge, cfg.seed);
      s.recordStep();
      return s;
    }
    const index = COURSE_VARIANTS['cone-course'].indexOf(opts.variant);
    if (index < 0) throw new Error(`Unknown cone course variant ${opts.variant}`);
    const seed = CONE_COURSE.variants[index]!;
    const course = buildCentreline();
    const world = await BenchWorld.create({ seed, egoStart: coneStart(seed), egoSpec: spec });
    populateConeWorld(world, course);
    const judge = new ConeJudge(world, course);
    const s = new BenchSession(opts, world, judge, seed, course);
    s.recordStep();
    return s;
  }

  get ended(): boolean {
    return this.judge.ended || this.stopReason !== null;
  }

  get speedCeilingMph(): number {
    return bench.speedCeilingMph[this.course];
  }

  get speedLimitMph(): number {
    if (this.course === 'cone-course') return CONE_COURSE.speedLimitMph;
    return (this.judge as LicenseExaminer).speedLimitMph;
  }

  // --- Prompt and tools ----------------------------------------------------

  system(): string {
    const r = (pct: number) => (pct === 100 ? minTurnRadius(TEST_CAR) : TEST_CAR.wheelbase / dtan(((pct / 100) * TEST_CAR.maxSteerDeg * PI) / 180));
    const values = {
      maxManeuverErrors: examinerConfig.maxManeuverErrors,
      length: TEST_CAR.length,
      width: TEST_CAR.width,
      steerRate: TEST_CAR.steerRatePctPerS,
      steerRateRest: TEST_CAR.steerRateAtRestPctPerS,
      radius100: r(100).toFixed(1),
      radius50: r(50).toFixed(0),
      radius25: r(25).toFixed(0),
      accel: TEST_CAR.maxAccel,
      brake: TEST_CAR.maxBrake,
      speedCeiling: this.speedCeilingMph,
      reverseMax: TEST_CAR.maxReverseMph,
      band: CONE_COURSE.bandM,
      modeParagraph: this.mode === 'paused' ? bench.pausedNote : bench.realtimeNote,
    };
    return fill(this.course === 'license-test' ? licensePrompt : conePrompt, values);
  }

  tools(): ToolSpec[] {
    const reason = { type: 'string', description: 'About twenty words: what you see and what this command is for.' };
    const tools: ToolSpec[] = [
      {
        name: 'observe',
        description: 'Look through a camera. Returns an image and the car state. "front" includes the rearview mirror inset; "left"/"right" look over that shoulder; "rear" looks back.',
        parameters: { type: 'object', properties: { view: { type: 'string', enum: [...VIEWS] } }, required: ['view'] },
      },
      {
        name: 'set_motion',
        description:
          'Drive. Replaces the running command. steering_pct is -100 (full left) to 100 (full right). target_speed in mph. The command runs for duration_s seconds, then the car brakes to a stop.',
        parameters: {
          type: 'object',
          properties: {
            direction: { type: 'string', enum: ['forward', 'reverse'] },
            steering_pct: { type: 'number', minimum: -100, maximum: 100 },
            target_speed: { type: 'number', minimum: 0, description: 'mph' },
            duration_s: { type: 'number', minimum: bench.durationRangeS[0], maximum: bench.durationRangeS[1] },
            reason,
          },
          required: ['direction', 'steering_pct', 'target_speed', 'duration_s', 'reason'],
        },
      },
    ];
    if (this.course === 'license-test') {
      tools.push({
        name: 'set_signal',
        description: 'Set the turn signal. It stays as set until changed.',
        parameters: { type: 'object', properties: { state: { type: 'string', enum: ['left', 'right', 'off'] } }, required: ['state'] },
      });
    }
    tools.push({
      name: 'stop_now',
      description: 'Brake as hard as the car can to a stop. The car stays stopped until the next set_motion.',
      parameters: { type: 'object', properties: { reason }, required: ['reason'] },
    });
    return tools;
  }

  opening(): string {
    const intro =
      this.course === 'license-test'
        ? 'The test is ready. You are parked at the right curb, stopped, signal off.'
        : 'The course is ready. You are at the start, stopped, facing along the course.';
    return `${intro}\n${this.stateText({})}`;
  }

  // --- Inputs --------------------------------------------------------------

  /**
   * Apply one input at the current step. Returns why it was rejected, or null.
   * Rejections are logged and change nothing.
   */
  apply(record: CommandRecord): string | null {
    const rec: CommandRecord = { ...record, step: this.world.step };
    const reject = (why: string) => {
      rec.rejected = why;
      this.commands.push(rec);
      return why;
    };
    if (this.ended && record.tool !== 'observe') return reject('The attempt has ended.');
    const a = rec.args;
    const ego = this.world.ego;
    switch (rec.tool) {
      case 'observe': {
        const view = (a.view ?? 'front') as View;
        if (!VIEWS.includes(view)) return reject(`view must be one of ${VIEWS.join(', ')}`);
        this.judge.noteObserve(view);
        this.lastView = view;
        this.commands.push(rec);
        return null;
      }
      case 'set_signal': {
        if (this.course !== 'license-test') return reject('There is no turn signal on this course.');
        const state = a.state as Signal;
        if (!['left', 'right', 'off'].includes(state)) return reject('state must be "left", "right" or "off"');
        ego.signal = state;
        this.commands.push(rec);
        return null;
      }
      case 'set_motion': {
        const direction = a.direction;
        if (direction !== 'forward' && direction !== 'reverse') return reject('direction must be "forward" or "reverse"');
        let steer = num(a.steering_pct);
        let speed = num(a.target_speed);
        let duration = num(a.duration_s);
        const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
        if (!Number.isFinite(steer)) return reject('steering_pct must be a number from -100 to 100');
        if (!Number.isFinite(speed) || speed < 0) return reject('target_speed must be a number of mph, 0 or more');
        if (!Number.isFinite(duration) || duration <= 0) return reject('duration_s must be a positive number of seconds');
        if (!reason) return reject('reason is required');
        if (speed > this.speedCeilingMph) return reject(`target_speed ${speed} mph is above the ${this.speedCeilingMph} mph ceiling; the previous command is still running`);
        steer = Math.max(-100, Math.min(100, steer));
        if (direction === 'reverse') speed = Math.min(speed, TEST_CAR.maxReverseMph);
        duration = Math.max(bench.durationRangeS[0]!, Math.min(bench.durationRangeS[1]!, duration));
        const index = this.commands.length;
        this.commands.push({ ...rec, args: { direction, steering_pct: steer, target_speed: speed, duration_s: duration, reason } });
        this.active = { index, tool: 'set_motion', endStep: this.world.step + Math.max(1, Math.round(duration * STEP_HZ)), steer, reverse: direction === 'reverse' };
        ego.input = { kind: 'target', targetSpeed: (direction === 'reverse' ? -1 : 1) * toMps(speed), targetSteer: steer, braking: 'normal' };
        this.caption(reason);
        return null;
      }
      case 'stop_now': {
        const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
        if (!reason) return reject('reason is required');
        const index = this.commands.length;
        this.commands.push({ ...rec, args: { reason } });
        const steer = ego.input.targetSteer;
        this.active = { index, tool: 'stop_now', endStep: Infinity, steer, reverse: false };
        ego.input = { kind: 'target', targetSpeed: 0, targetSteer: steer, braking: 'emergency' };
        this.caption(reason);
        return null;
      }
      case 'control': {
        // A person at the keyboard: pedals, steering target and signal, every frame they change.
        ego.input = {
          kind: 'pedals',
          throttle: Math.max(0, Math.min(1, num(a.throttle) || 0)),
          brake: Math.max(0, Math.min(1, num(a.brake) || 0)),
          reverse: a.reverse === true,
          targetSteer: Math.max(-100, Math.min(100, num(a.steer) || 0)),
        };
        if (this.course === 'license-test' && ['left', 'right', 'off'].includes(a.signal as string)) ego.signal = a.signal as Signal;
        this.active = null;
        this.commands.push(rec);
        return null;
      }
    }
  }

  private caption(text: string): void {
    this.captions.push({ t: this.world.t, step: this.world.step, kind: 'caption', text });
  }

  /** One fixed step of the world, the judge and command expiry. */
  advance(): void {
    if (this.ended) return;
    const w = this.world;
    if (this.active?.tool === 'set_motion' && w.step >= this.active.endStep) {
      // Expiry brakes the car; steering stays where it was asked to be.
      w.ego.input = { kind: 'target', targetSpeed: 0, targetSteer: this.active.steer, braking: 'normal' };
      this.active = null;
    }
    w.advance();
    this.judge.update();
    this.recordStep();
  }

  private recordStep(): void {
    const w = this.world;
    if (this.recordSteps) {
      const s = w.ego.state;
      this.steps.push(stepLine(w.step, w.t, s.x, s.y, s.heading, s.speed, s.steer, w.ego.signal, this.active?.index ?? -1));
    }
    if (w.step % HASH_EVERY === 0 || this.ended) {
      const last = this.hashes[this.hashes.length - 1];
      if (!last || last[0] !== w.step) this.hashes.push([w.step, w.hash()]);
    }
  }

  /** Paused mode: run until `endStep`, an examiner message, or the end. Returns seconds advanced. */
  private runPaused(endStep: number, until?: () => boolean): number {
    const w = this.world;
    const from = w.step;
    while (!this.ended && w.step < endStep) {
      this.advance();
      if (this.judge.hasMessages()) break;
      if (until?.()) break;
    }
    return (w.step - from) / STEP_HZ;
  }

  // --- Model tools ------------------------------------------------------------

  stateText(extra: Record<string, unknown>): string {
    const ego = this.world.ego;
    const s = ego.state;
    const left = this.active?.tool === 'set_motion' ? Math.max(0, (this.active.endStep - this.world.step) / STEP_HZ) : 0;
    const state: Record<string, unknown> = {
      ...extra,
      time: Math.round(this.world.t * 100) / 100,
      speed: Math.round(toMph(Math.abs(s.speed)) * 10) / 10,
      speedLimit: this.speedLimitMph,
      steeringAngle: Math.round(s.steer),
      gear: s.speed < -0.01 || this.active?.reverse ? 'reverse' : 'forward',
    };
    if (this.course === 'license-test') state.signal = ego.signal;
    state.commandTimeLeft = Math.round(left * 10) / 10;
    const messages = this.judge.takeMessages();
    if (messages.length) state.examiner = messages;
    state.status = this.ended ? `ended: ${this.endWords()}` : 'in progress';
    return JSON.stringify(state);
  }

  private endWords(): string {
    if (this.stopReason) return this.stopReason.reason;
    const j = this.judge;
    if (j.status === 'passed') return this.course === 'license-test' ? 'passed' : 'finished the course';
    return j instanceof LicenseExaminer ? `failed, ${j.finishReason}` : `failed, ${j.reason}`;
  }

  /** Execute a model's tool call. */
  async callTool(name: string, args: Record<string, unknown>, callId?: string, wall?: number): Promise<ToolReply> {
    const known = this.tools().some((t) => t.name === name);
    if (!known) return { text: JSON.stringify({ error: `Unknown tool ${name}` }), isError: true };
    if (this.ended) return { text: this.stateText({ error: 'The attempt has ended.' }), isError: true };
    if (name === 'observe') {
      const why = this.apply({ step: 0, tool: 'observe', args, callId, wall });
      if (why) return { text: this.stateText({ error: why }), isError: true };
      const view = (args.view ?? 'front') as View;
      let image: ToolReply['image'];
      if (this.frameSource) {
        const f = await this.frameSource.frame(this, view);
        const frameId = String(this.frames.length + 1).padStart(4, '0');
        this.frames.push({ id: frameId, step: this.world.step, t: this.world.t, view, file: `frames/${frameId}.png`, width: f.width, height: f.height });
        this.frameData.set(frameId, f.base64);
        image = { ...f, frameId };
      }
      return { text: this.stateText({ view }), image };
    }
    if (name === 'set_signal') {
      const why = this.apply({ step: 0, tool: 'set_signal', args, callId, wall });
      return why ? { text: this.stateText({ error: why }), isError: true } : { text: this.stateText({ signal_set: args.state }) };
    }
    if (name === 'set_motion') {
      const why = this.apply({ step: 0, tool: 'set_motion', args, callId, wall });
      if (why) return { text: this.stateText({ accepted: false, error: why }), isError: true };
      if (this.mode === 'paused') {
        const end = this.active!.endStep;
        const ran = this.runPaused(end);
        const interrupted = this.world.step < end && !this.ended ? 'the examiner spoke' : undefined;
        return { text: this.stateText({ accepted: true, ran: Math.round(ran * 100) / 100, ...(interrupted ? { interrupted } : {}) }) };
      }
      return { text: this.stateText({ accepted: true, acceptedAt: Math.round(this.world.t * 100) / 100 }) };
    }
    const why = this.apply({ step: 0, tool: 'stop_now', args, callId, wall });
    if (why) return { text: this.stateText({ error: why }), isError: true };
    if (this.mode === 'paused') {
      let still = 0;
      const ran = this.runPaused(this.world.step + Math.round(bench.stopNowMaxS * STEP_HZ), () => {
        still = Math.abs(this.world.ego.state.speed) < 0.01 ? still + 1 : 0;
        return still > 15;
      });
      return { text: this.stateText({ stopped: true, ran: Math.round(ran * 100) / 100 }) };
    }
    return { text: this.stateText({ stopped: true }) };
  }

  // --- Real time -------------------------------------------------------------

  startRealtime(nowMs: number): void {
    this.rtStart = nowMs;
    this.rtSteps = this.world.step;
  }

  /** Advance to wherever the wall clock says the world should be. */
  tickRealtime(nowMs: number): void {
    const target = this.rtSteps + Math.floor(((nowMs - this.rtStart) / 1000) * STEP_HZ);
    let n = 0;
    while (!this.ended && this.world.step < target && n < bench.realtimeMaxCatchUpSteps) {
      this.advance();
      n++;
    }
    if (this.world.step < target - bench.realtimeMaxCatchUpSteps) {
      // The host fell behind; slow the world rather than teleport it, and say so in the log.
      const lag = (target - this.world.step) / STEP_HZ;
      this.rtStart += lag * 1000;
      if (!this.notes.some((x) => x.startsWith('Real-time host fell behind'))) this.notes.push(`Real-time host fell behind the wall clock (first by ${lag.toFixed(2)} s).`);
    }
  }

  // --- Ending and results ------------------------------------------------------

  /** The harness (or a host) ended the attempt: refusal, limits, provider failure. */
  stop(status: RunResult['status'], reason: string): void {
    if (this.ended) return;
    this.stopReason = { status, reason };
    this.recordStep();
  }

  note(text: string): void {
    this.notes.push(text);
  }

  result(): RunResult {
    const j = this.judge;
    const driving = this.commands.filter((c) => !c.rejected && (c.tool === 'set_motion' || c.tool === 'set_signal' || c.tool === 'stop_now')).length;
    const observes = this.commands.filter((c) => c.tool === 'observe' && !c.rejected).length;
    const status: RunResult['status'] = this.stopReason && !j.ended ? this.stopReason.status : j.status === 'passed' ? 'passed' : 'failed';
    if (j instanceof LicenseExaminer) {
      const r = j.result();
      return {
        status,
        reason: j.ended ? r.reason : (this.stopReason?.reason ?? 'did not finish'),
        metrics: {
          passed: r.status === 'passed',
          critical: r.critical?.rule ?? null,
          maneuverErrors: r.maneuverErrors.length,
          laneChanges: r.laneChanges,
          mirrorChecks: r.laneChangesChecked,
          missedDirections: r.missedDirections,
          collisions: r.critical?.rule === 'collision' ? 1 : 0,
          timeS: r.status === 'passed' ? Math.round(r.timeS * 10) / 10 : null,
          simTimeS: Math.round(this.world.t * 10) / 10,
          commands: driving,
          observes,
        },
      };
    }
    const r = j.result();
    return {
      status,
      reason: j.ended ? r.reason : (this.stopReason?.reason ?? 'did not finish'),
      metrics: {
        passed: r.finished,
        progress: Math.round(r.progress * 1000) / 1000,
        progressM: Math.round(r.progressM * 10) / 10,
        coneHits: r.coneHits,
        collisions: r.collisions,
        timeS: r.finished ? Math.round(r.timeS * 10) / 10 : null,
        simTimeS: Math.round(this.world.t * 10) / 10,
        commands: driving,
        observes,
      },
    };
  }

  events(): EventRecord[] {
    return [...this.judge.events, ...this.captions].sort((a, b) => a.step - b.step || (a.kind === 'caption' ? 1 : 0) - (b.kind === 'caption' ? 1 : 0));
  }

  meta(cost: RunCost | null = null, endedAt: string | null = null): RunMeta {
    return {
      runlogVersion: RUNLOG_VERSION,
      runId: this.runId,
      product: 'bench',
      course: this.course,
      variant: this.variant,
      seed: this.seed,
      mode: this.mode,
      driver: this.driver,
      promptVersion: this.promptVersion,
      engineVersion: ENGINE_VERSION,
      stepHz: STEP_HZ,
      startedAt: this.startedAt,
      endedAt,
      steps: this.world.step,
      hashes: this.hashes,
      frames: this.frames.length,
      cost,
      result: this.result(),
      notes: this.notes,
    };
  }

  bundle(cost: RunCost | null = null, endedAt: string | null = new Date().toISOString()): RunBundle {
    return {
      meta: this.meta(cost, endedAt),
      commands: this.commands,
      events: this.events(),
      steps: this.steps,
      frames: this.frames,
      frameData: this.frameData,
      transcript: this.transcript,
    };
  }

  free(): void {
    this.world.free();
  }
}

/**
 * Re-simulate a run from its inputs. Calls `onStep` after every step so a
 * player can record poses. Returns the session at the end and whether every
 * recorded state hash matched.
 */
export async function resimulate(
  meta: Pick<RunMeta, 'course' | 'variant' | 'mode' | 'driver' | 'hashes' | 'steps'>,
  commands: readonly CommandRecord[],
  onStep?: (s: BenchSession) => void,
): Promise<{ session: BenchSession; verified: boolean; mismatchAt: number | null }> {
  const session = await BenchSession.create({ course: meta.course as CourseId, variant: meta.variant, mode: meta.mode, driver: meta.driver });
  session.recordSteps = false;
  const expected = new Map(meta.hashes);
  let mismatchAt: number | null = null;
  let i = 0;
  const check = () => {
    const want = expected.get(session.world.step);
    if (want !== undefined && mismatchAt === null && want !== session.world.hash()) mismatchAt = session.world.step;
  };
  check();
  onStep?.(session);
  while (session.world.step < meta.steps) {
    while (i < commands.length && commands[i]!.step === session.world.step) {
      const c = commands[i++]!;
      if (!c.rejected) session.apply(c);
    }
    if (session.judge.ended) break;
    session.advance();
    check();
    onStep?.(session);
  }
  return { session, verified: mismatchAt === null && expected.size > 0, mismatchAt };
}

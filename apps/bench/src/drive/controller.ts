/**
 * A visitor's test drive: the same session, examiner and driver's-seat camera
 * a model gets, stepped on the wall clock. Keys become pedals, steering and the
 * signal; held A, D or S look over a shoulder or back, which the examiner logs
 * exactly as it logs a model's observe(). With the delay on, every driving
 * input lands N seconds late.
 */
import { BenchSession, type ControlArgs, KeyboardDriver, type KeyState, LicenseExaminer, sameControl, type View } from '@roadtest/bench-city';
import { BenchScene, frameOf } from '@roadtest/bench-city/scene';
import { mirrorInset } from '@roadtest/bench-city/scene/frames';
import { PixelRenderer, RENDER } from '@roadtest/render';
import type { EventRecord } from '@roadtest/runlog';

export interface DriveHud {
  t: number;
  mph: number;
  limit: number;
  signal: 'left' | 'right' | 'off';
  blink: boolean;
  reverse: boolean;
  view: View;
  pending: number;
  ended: boolean;
}

const KEYMAP: Record<string, keyof KeyState> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  KeyA: 'lookLeft',
  KeyD: 'lookRight',
  KeyS: 'lookBack',
};

export class DriveController {
  readonly keys: KeyState = { up: false, down: false, left: false, right: false, lookLeft: false, lookRight: false, lookBack: false };
  private readonly kb = new KeyboardDriver();
  private readonly queue: Array<{ at: number; args: ControlArgs }> = [];
  private last: ControlArgs | null = null;
  private lastView: View = 'front';
  private lastNow = 0;
  private started = false;
  private readonly renderer: PixelRenderer;
  readonly scene: BenchScene;
  /** Examiner speech and marks, as they happen. */
  onMessage?: (text: string) => void;
  onMark?: (e: EventRecord) => void;
  private seenEvents = 0;

  private constructor(
    readonly session: BenchSession,
    canvas: HTMLCanvasElement,
    readonly delayS: number,
  ) {
    this.renderer = new PixelRenderer(canvas);
    this.scene = new BenchScene(session.world, session.coneCourse);
  }

  static async create(variant: string, delayS: number, label: string, canvas: HTMLCanvasElement): Promise<DriveController> {
    const session = await BenchSession.create({
      course: 'license-test',
      variant,
      mode: 'realtime',
      runId: `yours-${variant}`,
      driver: { kind: 'human', label, delayS },
    });
    return new DriveController(session, canvas, delayS);
  }

  keydown(code: string, repeat: boolean): boolean {
    if (code === 'KeyQ' || code === 'KeyE') {
      if (!repeat) this.kb.toggleSignal(code === 'KeyQ' ? 'left' : 'right');
      return true;
    }
    const k = KEYMAP[code];
    if (!k) return false;
    this.keys[k] = true;
    return true;
  }

  keyup(code: string): boolean {
    const k = KEYMAP[code];
    if (!k) return false;
    this.keys[k] = false;
    return true;
  }

  releaseAll(): void {
    for (const k of Object.keys(this.keys) as Array<keyof KeyState>) this.keys[k] = false;
  }

  /** One animation frame: inputs, the world, the picture. */
  frame(now: number): DriveHud {
    const s = this.session;
    if (!this.started) {
      s.startRealtime(now);
      this.started = true;
      this.lastNow = now;
    }
    const dt = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    const ego = s.world.ego;
    if (!s.ended) {
      const view = this.kb.view(this.keys);
      // A look is instant and logged like a model's observe(); only driving inputs are delayed.
      if (view !== this.lastView && view !== 'front') s.apply({ step: 0, tool: 'observe', args: { view } });
      this.lastView = view;
      const c = this.kb.control(this.keys, ego.state.speed, dt);
      if (!sameControl(this.last, c)) {
        this.queue.push({ at: now + this.delayS * 1000, args: c });
        this.last = c;
      }
      while (this.queue.length && this.queue[0]!.at <= now) s.apply({ step: 0, tool: 'control', args: { ...this.queue.shift()!.args } });
      s.tickRealtime(now);
    }
    const judge = s.judge as LicenseExaminer;
    for (const m of judge.takeMessages()) this.onMessage?.(m);
    const events = judge.events;
    while (this.seenEvents < events.length) {
      const e = events[this.seenEvents++]!;
      if (e.kind === 'mark') this.onMark?.(e);
    }
    const f = frameOf(s.world);
    this.scene.apply(f, dt);
    const mf = RENDER.modelFrame;
    const view = this.lastView;
    this.renderer.renderToCanvas(this.scene.scene, this.scene.rig.camera(view), mf.width, mf.height, view === 'front' ? mirrorInset(this.scene) : undefined);
    return {
      t: s.world.t,
      mph: Math.abs(ego.state.speed) / 0.44704,
      limit: s.speedLimitMph,
      signal: ego.signal,
      blink: Math.floor(s.world.t * 2.6) % 2 === 0,
      reverse: ego.state.speed < -0.05 || !!this.last?.reverse,
      view,
      pending: this.queue.length,
      ended: s.ended,
    };
  }

  endEarly(): void {
    this.session.stop('failed', 'ended the test early');
  }

  dispose(): void {
    this.renderer.dispose();
    this.scene.dispose();
    this.session.free();
  }
}

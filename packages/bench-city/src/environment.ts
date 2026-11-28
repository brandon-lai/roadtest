/**
 * A benchmark session as the harness sees it: the published prompt, the tool
 * schemas, and tool execution. The harness never knows what the tools do.
 *
 * Real-time mode: the host ticks the session on the wall clock while the
 * model thinks (`startClock`), so a slow answer lands on a later step.
 */
import type { Environment, HarnessStop, Part, ToolCall, ToolOutcome, TranscriptEvent } from '@roadtest/harness/types';
import type { TranscriptRecord } from '@roadtest/runlog';
import type { BenchSession } from './session';

export interface SessionEnvironmentOptions {
  /** Wall clock in ms; injectable for tests. */
  now?: () => number;
  /** Real-time tick interval in ms. */
  tickMs?: number;
}

export class SessionEnvironment implements Environment {
  readonly system: string;
  readonly tools;
  readonly observeTools = ['observe'];
  readonly commandTools = ['set_motion', 'set_signal', 'stop_now'];
  private readonly listeners: Array<() => void> = [];
  private readonly now: () => number;
  private readonly t0: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private doneFired = false;

  constructor(
    readonly session: BenchSession,
    private readonly opts: SessionEnvironmentOptions = {},
  ) {
    this.system = session.system();
    this.tools = session.tools();
    this.now = opts.now ?? Date.now;
    this.t0 = this.now();
  }

  /** Milliseconds since the attempt started, for the run log. */
  wall(): number {
    return this.now() - this.t0;
  }

  async opening(): Promise<Part[]> {
    if (this.session.mode === 'realtime') this.startClock();
    return [{ type: 'text', text: this.session.opening() }];
  }

  private startClock(): void {
    if (this.timer) return;
    this.session.startRealtime(this.now());
    this.timer = setInterval(() => {
      this.session.tickRealtime(this.now());
      this.checkDone();
    }, this.opts.tickMs ?? 1000 / 60);
  }

  private checkDone(): void {
    if (!this.session.ended || this.doneFired) return;
    this.doneFired = true;
    this.stopClock();
    for (const l of this.listeners) l();
  }

  stopClock(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async execute(call: ToolCall): Promise<ToolOutcome> {
    if (this.session.mode === 'realtime') this.session.tickRealtime(this.now());
    const reply = await this.session.callTool(call.name, call.args, call.id, this.wall());
    const parts: Part[] = [{ type: 'text', text: reply.text }];
    if (reply.image) parts.push({ type: 'image', mediaType: 'image/png', base64: reply.image.base64, frameId: reply.image.frameId });
    this.checkDone();
    return { parts, isError: reply.isError };
  }

  isDone(): boolean {
    return this.session.ended;
  }

  onDone(listener: () => void): void {
    this.listeners.push(listener);
  }

  abort(stop: HarnessStop): void {
    this.stopClock();
    const why = (() => {
      switch (stop.kind) {
        case 'refused':
          return `refused to drive: ${stop.text.slice(0, 200)}`;
        case 'token_limit':
          return `token limit reached (${stop.used} tokens)`;
        case 'turn_limit':
          return `turn limit reached (${stop.turns} requests)`;
        case 'spend_cap':
          return `spending cap reached for ${stop.provider}`;
        case 'provider_error':
          return `provider error: ${stop.message}`;
        case 'aborted':
          return `aborted: ${stop.message}`;
      }
    })();
    this.session.stop(stop.kind === 'refused' ? 'refused' : 'error', why);
  }

  /** The harness transcript as run-log lines, with frames referenced by id rather than embedded. */
  record(event: TranscriptEvent): void {
    const strip = (parts: Part[]) => parts.map((p) => (p.type === 'image' ? { type: 'image', frameId: p.frameId ?? null } : p));
    let rec: TranscriptRecord;
    if (event.kind === 'tool_result') rec = { ...event, wall: event.t - this.t0, outcome: { ...event.outcome, parts: strip(event.outcome.parts) } };
    else rec = { ...event, wall: event.t - this.t0 };
    delete (rec as { t?: number }).t;
    this.session.transcript.push(rec);
  }
}

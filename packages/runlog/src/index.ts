/**
 * The run log: everything needed to re-simulate, score, watch and audit a run.
 *
 * A run is a directory (or object-storage prefix) of plain files:
 *   meta.json        product, course, variant, seed, mode, driver, versions, cost, result, state hashes
 *   commands.json    every input in order, stamped with the sim step it took effect at
 *   events.json      examiner directions and marks, and the driver's captions
 *   steps.jsonl      one line per sim step: a summary of the car and the active command
 *   frames.json      index of the frames sent to the model, and frames/NNNN.png
 *   transcript.jsonl every model message, tool call and tool result with wall-clock times
 *
 * Replays never store video. They re-simulate from meta + commands and check
 * the state hashes as they go.
 */

export const RUNLOG_VERSION = 1;

export type Mode = 'paused' | 'realtime';

export type DriverInfo =
  | { kind: 'model'; provider: string; model: string; label: string; snapshot: string | null; reasoning: string }
  | { kind: 'scripted'; name: string; label: string }
  | { kind: 'human'; label: string; delayS: number };

export type RunStatus = 'passed' | 'failed' | 'refused' | 'error';

export interface RunResult {
  status: RunStatus;
  /** Plain words: "ran a red light", "left the course". */
  reason: string | null;
  /** Course-specific numbers (maneuver errors, progress, mirror checks...). */
  metrics: Record<string, number | string | boolean | null>;
}

export interface RunCost {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  usd: number | null;
}

export interface RunMeta {
  runlogVersion: number;
  runId: string;
  product: 'bench' | 'formula';
  course: string;
  variant: string;
  seed: number;
  mode: Mode;
  driver: DriverInfo;
  promptVersion: string;
  engineVersion: string;
  stepHz: number;
  startedAt: string;
  endedAt: string | null;
  steps: number;
  hashes: Array<[number, string]>;
  frames: number;
  cost: RunCost | null;
  result: RunResult | null;
  /** Reruns and anything else a reader should know. */
  notes: string[];
}

export type ToolName = 'observe' | 'set_motion' | 'set_signal' | 'stop_now' | 'control';

export interface CommandRecord {
  /** Sim step the input took effect at (applied before that step advanced). */
  step: number;
  tool: ToolName;
  args: Record<string, unknown>;
  /** Harness call id, when a model issued it. */
  callId?: string;
  /** Milliseconds since the run started, wall clock. */
  wall?: number;
  /** Rejected inputs are logged too; they changed nothing. */
  rejected?: string;
}

export interface EventRecord {
  t: number;
  step: number;
  kind: 'direction' | 'mark' | 'end' | 'caption';
  text: string;
  rule?: string;
  critical?: boolean;
}

export interface StepLine {
  s: number;
  t: number;
  x: number;
  y: number;
  h: number;
  v: number;
  st: number;
  sig: string;
  /** Index into commands.json of the active driving command, or -1. */
  cmd: number;
}

export interface FrameRecord {
  id: string;
  step: number;
  t: number;
  view: string;
  file: string;
  width: number;
  height: number;
}

export interface TranscriptRecord {
  wall: number;
  kind: string;
  [key: string]: unknown;
}

export interface RunBundle {
  meta: RunMeta;
  commands: CommandRecord[];
  events: EventRecord[];
  steps: StepLine[];
  frames: FrameRecord[];
  /** Frame id -> base64 PNG. Only present while recording. */
  frameData?: Map<string, string>;
  transcript: TranscriptRecord[];
}

const round = (v: number, d: number) => Math.round(v * d) / d;

export function stepLine(s: number, t: number, x: number, y: number, h: number, v: number, st: number, sig: string, cmd: number): StepLine {
  return { s, t: round(t, 1000), x: round(x, 1000), y: round(y, 1000), h: round(h, 10000), v: round(v, 1000), st: round(st, 100), sig, cmd };
}

export function toJsonl(rows: readonly unknown[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

export function fromJsonl<T>(text: string): T[] {
  return text
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}

/** Read a published run from any base URL (static site, R2 public bucket). */
export async function fetchRun(base: string, fetcher: typeof fetch = fetch): Promise<Omit<RunBundle, 'steps' | 'transcript'> & { steps?: StepLine[] }> {
  const get = async (name: string) => {
    const r = await fetcher(`${base}/${name}`);
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r;
  };
  const [meta, commands, events, frames] = await Promise.all([
    get('meta.json').then((r) => r.json() as Promise<RunMeta>),
    get('commands.json').then((r) => r.json() as Promise<CommandRecord[]>),
    get('events.json').then((r) => r.json() as Promise<EventRecord[]>),
    get('frames.json').then((r) => r.json() as Promise<FrameRecord[]>),
  ]);
  return { meta, commands, events, frames };
}

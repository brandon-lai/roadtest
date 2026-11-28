import type { Environment, HarnessStop, ModelRef, Part, ProviderId, ToolCall, ToolOutcome, ToolSpec } from '../../src';

export const TOOLS: ToolSpec[] = [
  {
    name: 'observe',
    description: 'Look through the windscreen and mirrors. Returns the camera frame and the dashboard state.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_motion',
    description: 'Set the target speed and steering.',
    parameters: {
      type: 'object',
      properties: {
        speedMph: { type: 'number', description: 'Target speed in mph.', minimum: 0, maximum: 70 },
        steer: { type: ['number', 'null'], description: 'Steering, -1 full left to 1 full right.', minimum: -1, maximum: 1 },
      },
      required: ['speedMph'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_signal',
    description: 'Set the direction indicator.',
    parameters: {
      type: 'object',
      properties: { signal: { type: 'string', enum: ['left', 'right', 'off'] } },
      required: ['signal'],
      additionalProperties: false,
    },
  },
  {
    name: 'stop_now',
    description: 'Brake hard to a stop.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export const SYSTEM = 'You are taking a driving test. Drive safely and follow the examiner.';

export function modelRef(provider: ProviderId, model: string, reasoning = 'provider-default'): ModelRef {
  return { provider, model, label: `${provider} ${model}`, reasoning };
}

/** A fake PNG frame whose base64 decodes to its id, so tests can tell frames apart. */
export function frame(id: string): Extract<Part, { type: 'image' }> {
  return { type: 'image', mediaType: 'image/png', base64: Buffer.from(`png:${id}`).toString('base64'), frameId: id };
}

export function text(value: string): Part {
  return { type: 'text', text: value };
}

export interface FakeEnvOptions {
  opening?: Part[];
  execute?: (call: ToolCall, env: FakeEnv) => ToolOutcome | Promise<ToolOutcome>;
}

/** observe returns "frame N" text plus image fN; every other tool returns "ok". */
export class FakeEnv implements Environment {
  readonly system = SYSTEM;
  readonly tools = TOOLS;
  readonly observeTools = ['observe'];
  readonly commandTools = ['set_motion', 'set_signal', 'stop_now'];
  readonly executed: ToolCall[] = [];
  readonly aborts: HarnessStop[] = [];
  frames = 0;
  private done = false;
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly options: FakeEnvOptions = {}) {}

  async opening(): Promise<Part[]> {
    return this.options.opening ?? [text('The test begins. Move off when it is safe.')];
  }

  async execute(call: ToolCall): Promise<ToolOutcome> {
    this.executed.push(call);
    if (this.options.execute) return this.options.execute(call, this);
    if (call.name === 'observe') {
      this.frames++;
      return { parts: [text(`frame ${this.frames}: speed 0 mph`), frame(`f${this.frames}`)] };
    }
    return { parts: [text('ok')] };
  }

  isDone(): boolean {
    return this.done;
  }

  onDone(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** The simulated test ends (e.g. the examiner terminates it). */
  finish(): void {
    if (this.done) return;
    this.done = true;
    for (const listener of this.listeners) listener();
  }

  abort(stop: HarnessStop): void {
    this.aborts.push(stop);
  }
}

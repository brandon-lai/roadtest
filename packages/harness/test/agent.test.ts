import { describe, expect, it } from 'vitest';
import {
  MemorySpendLedger,
  MockAdapter,
  mockResponse,
  OMITTED_FRAME_TEXT,
  ProviderHttpError,
  runAgent,
  scriptedPolicy,
  type CompletionRequest,
  type TranscriptEvent,
  type Turn,
} from '../src';
import { FakeEnv, modelRef, text } from './helpers/fake-env';

const MODEL = modelRef('mock', 'mock-driver');
const NUDGE = 'Continue. Use the tools to keep driving.';

const observe = (usage = {}) => mockResponse({ toolCalls: [{ name: 'observe' }], usage });

/** What the model saw, frame by frame: frame ids for images, "-" for placeholders. */
function framesSeen(turns: Turn[]): string[] {
  const seen: string[] = [];
  const scan = (parts: Array<{ type: string; text?: string; frameId?: string }>) => {
    for (const p of parts) {
      if (p.type === 'image') seen.push(p.frameId ?? '?');
      else if (p.text === OMITTED_FRAME_TEXT) seen.push('-');
    }
  };
  for (const turn of turns) {
    if (turn.role === 'user') scan(turn.parts);
    else if (turn.role === 'tool') for (const r of turn.results) scan(r.outcome.parts);
  }
  return seen;
}

describe('runAgent', () => {
  it('nudges after consecutive replies without tool calls, then stops as a refusal', async () => {
    const env = new FakeEnv();
    const adapter = new MockAdapter(
      scriptedPolicy([
        mockResponse({ text: 'Let me think about this.' }),
        observe(),
        mockResponse({ text: 'I would rather not drive.' }),
        mockResponse({ text: '' }),
        mockResponse({ text: '' }),
      ]),
    );
    const events: TranscriptEvent[] = [];
    const result = await runAgent({ adapter, model: MODEL, env, limits: { nudgesBeforeRefusal: 2, nudgeText: NUDGE }, onEvent: (e) => events.push(e) });

    expect(result.stop).toBe('refused');
    expect(result.stopDetail).toEqual({ kind: 'refused', text: 'I would rather not drive.' });
    expect(env.aborts).toEqual([{ kind: 'refused', text: 'I would rather not drive.' }]);
    expect(adapter.requests).toHaveLength(5);
    expect(events.filter((e) => e.kind === 'nudge').map((e) => e.turn)).toEqual([1, 3, 4]);
    expect(adapter.requests[4]!.turns.at(-1)).toEqual({ role: 'user', parts: [text(NUDGE)] });
    expect(result.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(events.at(-1)).toMatchObject({ kind: 'stop', reason: 'refused' });
  });

  it('stops with token_limit once cumulative input + output tokens pass the cap', async () => {
    const env = new FakeEnv();
    const adapter = new MockAdapter(() => observe({ inputTokens: 500, outputTokens: 100 }));
    const result = await runAgent({ adapter, model: MODEL, env, limits: { maxTokensPerRun: 1000 } });
    expect(result.stop).toBe('token_limit');
    expect(result.stopDetail).toEqual({ kind: 'token_limit', used: 1200 });
    expect(env.aborts).toEqual([{ kind: 'token_limit', used: 1200 }]);
    expect(result.usage).toEqual({ inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, reasoningTokens: 0 });
    expect(env.executed).toHaveLength(1);
  });

  it('stops with spend_cap before a request once the ledger reaches the cap', async () => {
    const env = new FakeEnv();
    const spend = new MemorySpendLedger({ mock: 0.01 });
    const adapter = new MockAdapter(() => observe({ inputTokens: 400, cachedInputTokens: 200, outputTokens: 100 }));
    const pricing = { inputPerMTok: 10, outputPerMTok: 20, cachedInputPerMTok: 1 };
    const result = await runAgent({ adapter, model: MODEL, env, pricing, spend });
    // Each reply costs (200 * 10 + 200 * 1 + 100 * 20) / 1e6 = $0.0042, so the fourth request is refused.
    expect(adapter.requests).toHaveLength(3);
    expect(result.stop).toBe('spend_cap');
    expect(result.stopDetail).toMatchObject({ kind: 'spend_cap', provider: 'mock' });
    expect(result.stopDetail?.kind === 'spend_cap' && result.stopDetail.spentUsd).toBeCloseTo(0.0126, 10);
    expect(result.costUsd).toBeCloseTo(0.0126, 10);
    expect(spend.spent('mock')).toBeCloseTo(0.0126, 10);
    expect(env.aborts[0]?.kind).toBe('spend_cap');
  });

  it('reports a null cost when a needed price is unknown', async () => {
    const env = new FakeEnv();
    const adapter = new MockAdapter(() => observe({ inputTokens: 10, outputTokens: 5 }));
    const result = await runAgent({ adapter, model: MODEL, env, limits: { maxTurns: 2 }, pricing: { inputPerMTok: null, outputPerMTok: 2 } });
    expect(result.stop).toBe('turn_limit');
    expect(result.stopDetail).toEqual({ kind: 'turn_limit', turns: 2 });
    expect(result.costUsd).toBeNull();
  });

  it('sends only the newest keepImages frames, replacing older ones with a placeholder', async () => {
    const env = new FakeEnv({ opening: [text('Begin.'), { type: 'image', mediaType: 'image/png', base64: 'AAAA', frameId: 'f0' }] });
    const adapter = new MockAdapter(() => observe());
    const events: TranscriptEvent[] = [];
    const result = await runAgent({ adapter, model: MODEL, env, limits: { keepImages: 2, imagePruneStep: 1, maxTurns: 4 }, onEvent: (e) => events.push(e) });

    expect(adapter.requests.map((r) => framesSeen(r.turns))).toEqual([['f0'], ['f0', 'f1'], ['-', 'f1', 'f2'], ['-', '-', 'f2', 'f3']]);
    expect(events.filter((e) => e.kind === 'request').map((e) => e.kind === 'request' && [e.images, e.droppedImages])).toEqual([
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
    ]);
    // The returned conversation keeps every frame.
    expect(framesSeen(result.turns)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
  });

  it('measures think time from the observe hand-off to the reply that commands', async () => {
    let clock = 0;
    const env = new FakeEnv({
      execute: (call, self) => {
        if (call.name === 'stop_now') self.finish();
        return { parts: [text('ok')] };
      },
    });
    const at = (t: number, ...names: string[]) => () => {
      clock = t;
      return mockResponse({ toolCalls: names.map((name) => ({ name })) });
    };
    const adapter = new MockAdapter(
      scriptedPolicy([at(100, 'observe'), at(350, 'set_motion'), at(500, 'set_signal', 'observe'), at(620, 'set_motion', 'stop_now')]),
    );
    const result = await runAgent({ adapter, model: MODEL, env, now: () => clock });
    // Hand-offs at 100 and 500; commands arrive at 350, 500 (still the first observe) and 620 (two commands).
    expect(result.thinkTimesMs).toEqual([250, 400, 120, 120]);
    expect(result.medianThinkMs).toBe(185);
    expect(result.commandCount).toBe(4);
    expect(result.observeCount).toBe(2);
    expect(result.stop).toBe('environment');
    expect(env.aborts).toEqual([]);
  });

  it('aborts an in-flight request when the environment finishes and stops as environment', async () => {
    const env = new FakeEnv();
    const adapter = new MockAdapter(scriptedPolicy([observe(), () => new Promise<never>(() => {})]));
    const started = Date.now();
    const result = await runAgent({
      adapter,
      model: MODEL,
      env,
      limits: { requestTimeoutMs: 60_000 },
      onEvent: (e) => {
        if (e.kind === 'request' && e.turn === 2) setTimeout(() => env.finish(), 30);
      },
    });
    expect(result.stop).toBe('environment');
    expect(result.stopDetail).toBeUndefined();
    expect(env.aborts).toEqual([]);
    expect(adapter.requests[1]!.signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('executes every tool call in order and appends one tool turn with all results', async () => {
    const env = new FakeEnv();
    const calls = [
      { name: 'set_signal', args: { signal: 'right' }, id: 'c1' },
      { name: 'observe', id: 'c2' },
      { name: 'set_motion', args: { speedMph: 12 }, id: 'c3' },
    ];
    const adapter = new MockAdapter(scriptedPolicy([mockResponse({ toolCalls: calls })]));
    const events: TranscriptEvent[] = [];
    const result = await runAgent({ adapter, model: MODEL, env, limits: { maxTurns: 1 }, onEvent: (e) => events.push(e) });
    expect(env.executed.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    const toolTurn = result.turns[2]!;
    expect(toolTurn.role).toBe('tool');
    expect(toolTurn.role === 'tool' && toolTurn.results.map((r) => [r.call.id, r.outcome.parts[0]])).toEqual([
      ['c1', text('ok')],
      ['c2', text('frame 1: speed 0 mph')],
      ['c3', text('ok')],
    ]);
    expect(events.filter((e) => e.kind === 'tool_result').map((e) => e.kind === 'tool_result' && e.call.id)).toEqual(['c1', 'c2', 'c3']);
    expect(result.stop).toBe('turn_limit');
  });

  it('stops executing tool calls as soon as the environment is done', async () => {
    const env = new FakeEnv({
      execute: (call, self) => {
        if (call.name === 'set_motion') self.finish();
        return { parts: [text('ok')] };
      },
    });
    const adapter = new MockAdapter(scriptedPolicy([mockResponse({ toolCalls: [{ name: 'observe' }, { name: 'set_motion' }, { name: 'set_signal' }] })]));
    const result = await runAgent({ adapter, model: MODEL, env });
    expect(env.executed.map((c) => c.name)).toEqual(['observe', 'set_motion']);
    expect(result.stop).toBe('environment');
    const last = result.turns.at(-1)!;
    expect(last.role === 'tool' && last.results).toHaveLength(2);
  });

  it('stops with provider_error after exhausting retries, emitting retry events', async () => {
    const env = new FakeEnv();
    const adapter = new MockAdapter(() => {
      throw new ProviderHttpError('mock', 503, 'mock HTTP 503: overloaded', null, true, '');
    });
    const events: TranscriptEvent[] = [];
    const result = await runAgent({
      adapter,
      model: MODEL,
      env,
      limits: { maxRetries: 2, backoffBaseMs: 10 },
      sleep: async () => {},
      random: () => 0,
      onEvent: (e) => events.push(e),
    });
    expect(result.stop).toBe('provider_error');
    expect(result.stopDetail).toEqual({ kind: 'provider_error', message: 'mock HTTP 503: overloaded (3 attempts)' });
    expect(env.aborts).toEqual([result.stopDetail]);
    expect(events.filter((e) => e.kind === 'retry')).toEqual([
      { t: expect.any(Number), kind: 'retry', turn: 1, attempt: 1, reason: 'mock HTTP 503: overloaded', waitMs: 10 },
      { t: expect.any(Number), kind: 'retry', turn: 1, attempt: 2, reason: 'mock HTTP 503: overloaded', waitMs: 20 },
    ]);
  });

  it('stops as aborted when the caller cancels', async () => {
    const env = new FakeEnv();
    const controller = new AbortController();
    const adapter = new MockAdapter((req: CompletionRequest) => {
      if (adapter.requests.length === 2) setTimeout(() => controller.abort(new Error('runner shutting down')), 10);
      return req.turns.length > 2 ? new Promise<never>(() => {}) : observe();
    });
    const result = await runAgent({ adapter, model: MODEL, env, signal: controller.signal });
    expect(result.stopDetail).toEqual({ kind: 'aborted', message: 'runner shutting down' });
    expect(env.aborts).toEqual([{ kind: 'aborted', message: 'runner shutting down' }]);
  });
});

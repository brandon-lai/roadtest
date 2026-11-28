import { defaultLimits, type AgentLimits } from './config';
import { pruneImages } from './prune';
import { completeWithRetry, RequestAbortedError, type RetryResult } from './retry';
import type { SpendLedger } from './spend';
import type {
  Environment,
  HarnessStop,
  ModelRef,
  Pricing,
  ProviderAdapter,
  ToolCall,
  ToolOutcome,
  TranscriptEvent,
  Turn,
  Usage,
} from './types';
import { addUsage, costUsd, emptyUsage } from './usage';
import { median } from './util';

export interface AgentOptions {
  adapter: ProviderAdapter;
  model: ModelRef;
  env: Environment;
  /** Overrides on top of config/harness.json. */
  limits?: Partial<AgentLimits>;
  pricing?: Pricing;
  spend?: SpendLedger;
  onEvent?: (event: TranscriptEvent) => void;
  now?: () => number;
  /** Cancels the attempt from outside (runner shutdown); the attempt stops as 'aborted'. */
  signal?: AbortSignal;
  /** Backoff wait; injectable so tests need not sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Jitter source for backoff. */
  random?: () => number;
}

export interface AgentResult {
  stop: 'environment' | HarnessStop['kind'];
  stopDetail?: HarnessStop;
  /** The full conversation, images unpruned. */
  turns: Turn[];
  usage: Usage;
  costUsd: number | null;
  /** The model id the provider last reported serving. */
  snapshot: string | null;
  thinkTimesMs: number[];
  medianThinkMs: number | null;
  commandCount: number;
  observeCount: number;
}

function describeStop(stop: HarnessStop | undefined): string {
  if (!stop) return 'environment';
  switch (stop.kind) {
    case 'refused':
      return 'refused';
    case 'token_limit':
      return `token_limit: ${stop.used} tokens`;
    case 'turn_limit':
      return `turn_limit: ${stop.turns} turns`;
    case 'spend_cap':
      return `spend_cap: ${stop.provider} spent $${stop.spentUsd.toFixed(4)}`;
    case 'provider_error':
      return `provider_error: ${stop.message}`;
    case 'aborted':
      return `aborted: ${stop.message}`;
  }
}

function abortMessage(signal: AbortSignal | undefined): string {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error && reason.name !== 'AbortError') return reason.message;
  if (typeof reason === 'string' && reason) return reason;
  return 'cancelled by the caller';
}

/**
 * Drives one attempt: asks the model, executes its tool calls in order and feeds the results back until the
 * environment finishes or a harness limit ends the attempt (in which case env.abort is called).
 */
export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const { adapter, model, env } = options;
  const limits: AgentLimits = { ...defaultLimits(), ...options.limits };
  const now = options.now ?? Date.now;
  const emit = (event: TranscriptEvent) => options.onEvent?.(event);
  const observeTools = new Set(env.observeTools);
  const commandTools = new Set(env.commandTools);

  const finished = new AbortController();
  env.onDone(() => finished.abort());
  const signal = options.signal ? AbortSignal.any([finished.signal, options.signal]) : finished.signal;

  const turns: Turn[] = [{ role: 'user', parts: await env.opening() }];
  let usage = emptyUsage();
  let cost: number | null = options.pricing ? 0 : null;
  let snapshot: string | null = null;
  const thinkTimesMs: number[] = [];
  let commandCount = 0;
  let observeCount = 0;
  let requests = 0;
  let nudges = 0;
  let refusalText = '';
  // Think time runs from the request that hands an observe result to the model to the reply that acts on it.
  let observeHandedAt: number | null = null;
  let observePending = false;

  const finish = (stop?: HarnessStop): AgentResult => {
    if (stop) env.abort(stop);
    emit({ t: now(), kind: 'stop', reason: describeStop(stop) });
    const result: AgentResult = {
      stop: stop?.kind ?? 'environment',
      turns,
      usage,
      costUsd: cost,
      snapshot,
      thinkTimesMs,
      medianThinkMs: median(thinkTimesMs),
      commandCount,
      observeCount,
    };
    if (stop) result.stopDetail = stop;
    return result;
  };
  const environmentEnded = () => finished.signal.aborted || env.isDone();

  for (;;) {
    if (environmentEnded()) return finish();
    if (options.signal?.aborted) return finish({ kind: 'aborted', message: abortMessage(options.signal) });
    if (requests >= limits.maxTurns) return finish({ kind: 'turn_limit', turns: requests });
    if (options.spend) {
      const cap = options.spend.cap(model.provider);
      const spent = options.spend.spent(model.provider);
      if (cap !== null && spent >= cap) return finish({ kind: 'spend_cap', provider: model.provider, spentUsd: spent });
    }

    const turn = ++requests;
    const pruned = pruneImages(turns, limits.keepImages, limits.imagePruneStep);
    const sentAt = now();
    if (observePending) {
      observeHandedAt = sentAt;
      observePending = false;
    }
    emit({ t: sentAt, kind: 'request', turn, images: pruned.images, droppedImages: pruned.droppedImages });

    let result: RetryResult;
    try {
      result = await completeWithRetry(
        adapter,
        { model, system: env.system, turns: pruned.turns, tools: env.tools, maxOutputTokens: limits.maxOutputTokensPerTurn },
        {
          policy: limits,
          signal,
          now,
          sleep: options.sleep,
          random: options.random,
          onRetry: (n) => emit({ t: now(), kind: 'retry', turn, attempt: n.attempt, reason: n.reason, waitMs: n.waitMs }),
        },
      );
    } catch (err) {
      if (err instanceof RequestAbortedError) {
        if (environmentEnded()) return finish();
        return finish({ kind: 'aborted', message: abortMessage(options.signal) });
      }
      return finish({ kind: 'provider_error', message: err instanceof Error ? err.message : String(err) });
    }

    const arrivedAt = now();
    const { response } = result;
    usage = addUsage(usage, response.usage);
    const delta = costUsd(response.usage, options.pricing);
    cost = cost === null || delta === null ? null : cost + delta;
    if (delta !== null) options.spend?.add(model.provider, delta);
    if (response.snapshot) snapshot = response.snapshot;
    turns.push({ role: 'assistant', text: response.text, toolCalls: response.toolCalls, providerState: response.providerState });
    emit({
      t: arrivedAt,
      kind: 'response',
      turn,
      text: response.text,
      toolCalls: response.toolCalls,
      usage: response.usage,
      snapshot: response.snapshot,
      stopReason: response.stopReason,
      latencyMs: result.latencyMs,
    });

    if (environmentEnded()) return finish();
    const used = usage.inputTokens + usage.outputTokens;
    if (used > limits.maxTokensPerRun) return finish({ kind: 'token_limit', used });

    if (response.toolCalls.length === 0) {
      if (response.text.trim()) refusalText = response.text;
      if (nudges >= limits.nudgesBeforeRefusal) return finish({ kind: 'refused', text: refusalText });
      nudges++;
      turns.push({ role: 'user', parts: [{ type: 'text', text: limits.nudgeText }] });
      emit({ t: now(), kind: 'nudge', turn, text: limits.nudgeText });
      continue;
    }
    nudges = 0;
    refusalText = '';

    const results: Array<{ call: ToolCall; outcome: ToolOutcome }> = [];
    for (const call of response.toolCalls) {
      if (env.isDone()) break;
      let outcome: ToolOutcome;
      try {
        outcome = await env.execute(call);
      } catch (err) {
        if (results.length > 0) turns.push({ role: 'tool', results });
        const message = err instanceof Error ? err.message : String(err);
        return finish({ kind: 'aborted', message: `environment failed to execute ${call.name}: ${message}` });
      }
      results.push({ call, outcome });
      if (observeTools.has(call.name)) {
        observeCount++;
        observePending = true;
      }
      if (commandTools.has(call.name)) {
        commandCount++;
        if (observeHandedAt !== null) thinkTimesMs.push(arrivedAt - observeHandedAt);
      }
      emit({ t: now(), kind: 'tool_result', turn, call, outcome });
    }
    if (results.length > 0) turns.push({ role: 'tool', results });
  }
}

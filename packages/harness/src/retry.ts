import { ProviderHttpError, ProviderNetworkError } from './errors';
import type { CompletionRequest, CompletionResponse, ProviderAdapter } from './types';

export interface RetryPolicy {
  requestTimeoutMs: number;
  maxRetries: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  retryAfterMaxMs: number;
}

export interface RetryNotice {
  /** 1-based retry number. */
  attempt: number;
  reason: string;
  waitMs: number;
}

export interface RetryOptions {
  policy: RetryPolicy;
  /** Aborts the request in flight and any backoff wait. */
  signal?: AbortSignal;
  onRetry?: (notice: RetryNotice) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export interface RetryResult {
  response: CompletionResponse;
  /** Duration of the attempt that succeeded. */
  latencyMs: number;
  attempts: number;
}

/** `signal` fired: the caller (environment finished, run cancelled) stopped the request. */
export class RequestAbortedError extends Error {
  override name = 'RequestAbortedError';
}

/** The request failed for good: a non-retryable error, or retries ran out. */
export class ProviderFailure extends Error {
  override name = 'ProviderFailure';

  constructor(
    message: string,
    readonly attempts: number,
    readonly status: number | null,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RequestAbortedError('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RequestAbortedError('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Delay before retry number `retry` (1-based): the server's wait when sane, else capped exponential with jitter. */
export function backoffDelay(retry: number, policy: RetryPolicy, retryAfterMs: number | null, random: () => number = Math.random): number {
  if (retryAfterMs !== null && retryAfterMs >= 0 && retryAfterMs <= policy.retryAfterMaxMs) return Math.round(retryAfterMs);
  const exp = Math.min(policy.backoffMaxMs, policy.backoffBaseMs * 2 ** (retry - 1));
  return Math.round(exp * (1 - 0.25 * random()));
}

interface Classified {
  retryable: boolean;
  reason: string;
  retryAfterMs: number | null;
  status: number | null;
}

function classify(err: unknown, timedOut: boolean, timeoutMs: number): Classified {
  if (timedOut) return { retryable: true, reason: `timeout after ${timeoutMs}ms`, retryAfterMs: null, status: null };
  if (err instanceof ProviderHttpError) {
    return { retryable: err.retryable, reason: err.message, retryAfterMs: err.retryAfterMs, status: err.status };
  }
  if (err instanceof ProviderNetworkError) return { retryable: true, reason: `network error: ${err.message}`, retryAfterMs: null, status: null };
  return { retryable: false, reason: err instanceof Error ? err.message : String(err), retryAfterMs: null, status: null };
}

/** adapter.complete with a per-attempt timeout, retries and abort. */
export async function completeWithRetry(adapter: ProviderAdapter, request: CompletionRequest, options: RetryOptions): Promise<RetryResult> {
  const { policy, signal } = options;
  const wait = options.sleep ?? sleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) throw new RequestAbortedError('aborted');
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), policy.requestTimeoutMs);
    const attemptSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const started = now();
    let failure: Classified;
    try {
      const response = await adapter.complete({ ...request, signal: attemptSignal });
      return { response, latencyMs: now() - started, attempts: attempt };
    } catch (err) {
      if (signal?.aborted) throw new RequestAbortedError('aborted', { cause: err });
      failure = classify(err, timeout.signal.aborted, policy.requestTimeoutMs);
      if (!failure.retryable || attempt > policy.maxRetries) {
        const tries = attempt === 1 ? '1 attempt' : `${attempt} attempts`;
        throw new ProviderFailure(`${failure.reason} (${tries})`, attempt, failure.status, { cause: err });
      }
    } finally {
      clearTimeout(timer);
    }
    const waitMs = backoffDelay(attempt, policy, failure.retryAfterMs, random);
    options.onRetry?.({ attempt, reason: failure.reason, waitMs });
    await wait(waitMs, signal);
  }
}

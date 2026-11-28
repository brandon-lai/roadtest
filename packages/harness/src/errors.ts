import type { IncomingHttpHeaders } from 'node:http';
import type { ProviderId } from './types';
import { isRecord } from './util';

/** A non-2xx reply from a provider (or a 2xx whose body carries an error). */
export class ProviderHttpError extends Error {
  override name = 'ProviderHttpError';

  constructor(
    readonly provider: ProviderId,
    readonly status: number,
    message: string,
    /** Server-requested wait before retrying, when it sent one. */
    readonly retryAfterMs: number | null,
    readonly retryable: boolean,
    readonly body: string,
  ) {
    super(message);
  }
}

/** The request never produced an HTTP reply: refused, reset, DNS, TLS. Always retryable. */
export class ProviderNetworkError extends Error {
  override name = 'ProviderNetworkError';

  constructor(
    readonly provider: ProviderId,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** A 2xx reply the adapter could not understand. Not retryable. */
export class ProviderResponseError extends Error {
  override name = 'ProviderResponseError';

  constructor(
    readonly provider: ProviderId,
    message: string,
  ) {
    super(message);
  }
}

/** The status codes the official Anthropic and OpenAI SDKs retry: 408, 409, 429 and every 5xx (incl. Anthropic's 529). */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** `retry-after-ms` (OpenAI/Anthropic) wins over `retry-after` (seconds or an HTTP date). */
export function parseRetryAfter(headers: IncomingHttpHeaders, now: number = Date.now()): number | null {
  const ms = header(headers, 'retry-after-ms');
  if (ms !== undefined) {
    const value = Number(ms);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const after = header(headers, 'retry-after');
  if (after === undefined || after.trim() === '') return null;
  const seconds = Number(after);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : null;
  const date = Date.parse(after);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** Pulls a readable message out of the error envelopes the providers use. */
export function errorMessageFromBody(body: string): string {
  try {
    const json: unknown = JSON.parse(body);
    if (isRecord(json)) {
      const error = json.error;
      if (isRecord(error) && typeof error.message === 'string') {
        const type = typeof error.type === 'string' ? error.type : typeof error.status === 'string' ? error.status : '';
        return type ? `${type}: ${error.message}` : error.message;
      }
      if (typeof error === 'string') return error;
      if (typeof json.message === 'string') return json.message;
    }
  } catch {
    // Not JSON (a proxy's HTML page, say); fall through to the raw text.
  }
  return body.length > 500 ? `${body.slice(0, 500)}…` : body;
}

export interface HttpErrorInput {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export function httpError(provider: ProviderId, res: HttpErrorInput, retryAfterMs?: number | null): ProviderHttpError {
  const shouldRetry = header(res.headers, 'x-should-retry');
  const retryable = shouldRetry === 'true' ? true : shouldRetry === 'false' ? false : isRetryableStatus(res.status);
  const wait = parseRetryAfter(res.headers) ?? retryAfterMs ?? null;
  return new ProviderHttpError(
    provider,
    res.status,
    `${provider} HTTP ${res.status}: ${errorMessageFromBody(res.body)}`,
    wait,
    retryable,
    res.body,
  );
}

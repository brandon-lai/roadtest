import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { httpError, ProviderNetworkError, ProviderResponseError } from './errors';
import type { ProviderId } from './types';

export interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function decode(raw: Buffer, encoding: string): Buffer {
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return gunzipSync(raw);
    case 'deflate':
      return inflateSync(raw);
    case 'br':
      return brotliDecompressSync(raw);
    default:
      return raw;
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || (err as NodeJS.ErrnoException).code === 'ABORT_ERR');
}

/**
 * POST a JSON body. node:http rather than fetch: undici's fixed 300 s header
 * and body timeouts would cut off long reasoning requests, and the harness
 * already owns timeouts through the AbortSignal.
 * Rejects with the signal's AbortError when aborted, ProviderNetworkError when
 * no HTTP reply arrived; any HTTP status resolves.
 */
export function httpPost(
  provider: ProviderId,
  url: string,
  headers: Record<string, string>,
  payload: string,
  signal?: AbortSignal,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted', 'AbortError'));
      return;
    }
    const target = new URL(url);
    const send = target.protocol === 'https:' ? httpsRequest : target.protocol === 'http:' ? httpRequest : null;
    if (!send) {
      reject(new ProviderNetworkError(provider, `unsupported URL protocol ${target.protocol}`));
      return;
    }
    const data = Buffer.from(payload, 'utf8');
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      if (isAbort(err) || signal?.aborted) reject(new DOMException('The operation was aborted', 'AbortError'));
      else reject(new ProviderNetworkError(provider, err instanceof Error ? err.message : String(err), { cause: err }));
    };
    const req = send(
      target,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': String(data.length), 'accept-encoding': 'gzip, deflate, br' },
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', fail);
        res.on('close', () => {
          if (!res.complete) fail(new Error('connection closed before the response finished'));
        });
        res.on('end', () => {
          if (settled) return;
          let body: string;
          try {
            body = decode(Buffer.concat(chunks), String(res.headers['content-encoding'] ?? '').toLowerCase()).toString('utf8');
          } catch (err) {
            fail(err);
            return;
          }
          settled = true;
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('error', fail);
    req.end(data);
  });
}

/** POST, then throw a ProviderHttpError on non-2xx and parse the JSON body. */
export async function postJson(
  provider: ProviderId,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
  retryAfterFromBody?: (body: string) => number | null,
): Promise<unknown> {
  const res = await httpPost(provider, url, { 'content-type': 'application/json', ...headers }, JSON.stringify(body), signal);
  if (res.status < 200 || res.status >= 300) throw httpError(provider, res, retryAfterFromBody?.(res.body));
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new ProviderResponseError(provider, `${provider} returned HTTP ${res.status} with a non-JSON body: ${res.body.slice(0, 200)}`);
  }
}

/** `base` may or may not already end in the version segment (SDK env conventions differ). */
export function versionedUrl(base: string, version: string, path: string): string {
  const trimmed = base.replace(/\/+$/, '');
  return trimmed.endsWith(`/${version}`) ? `${trimmed}${path}` : `${trimmed}/${version}${path}`;
}

import type { CompletionRequest, CompletionResponse, ProviderAdapter, ToolCall, Usage } from '../types';

export type MockPolicy = (req: CompletionRequest) => CompletionResponse | Promise<CompletionResponse>;

/** Answers with a policy function instead of a model: tests and offline dry runs of the whole pipeline. */
export class MockAdapter implements ProviderAdapter {
  readonly id = 'mock' as const;
  /** Every request received, in order (turns are the pruned copies the model would have seen). */
  readonly requests: CompletionRequest[] = [];

  constructor(private readonly policy: MockPolicy) {}

  complete(req: CompletionRequest): Promise<CompletionResponse> {
    this.requests.push(req);
    const signal = req.signal;
    if (signal?.aborted) return Promise.reject(new DOMException('The operation was aborted', 'AbortError'));
    const answer = Promise.resolve().then(() => this.policy(req));
    if (!signal) return answer;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new DOMException('The operation was aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      answer.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }
}

let mockCallCounter = 0;

export interface MockResponseInit {
  text?: string;
  toolCalls?: Array<{ name: string; args?: Record<string, unknown>; id?: string }>;
  usage?: Partial<Usage>;
  snapshot?: string;
  stopReason?: string;
  providerState?: unknown;
}

/** A CompletionResponse with defaults filled in; tool calls get unique ids unless given. */
export function mockResponse(init: MockResponseInit = {}): CompletionResponse {
  const toolCalls: ToolCall[] = (init.toolCalls ?? []).map((c) => ({ id: c.id ?? `mock_call_${++mockCallCounter}`, name: c.name, args: c.args ?? {} }));
  const response: CompletionResponse = {
    text: init.text ?? '',
    toolCalls,
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, ...init.usage },
    snapshot: init.snapshot ?? 'mock-1',
    stopReason: init.stopReason ?? (toolCalls.length > 0 ? 'tool_use' : 'end_turn'),
  };
  if (init.providerState !== undefined) response.providerState = init.providerState;
  return response;
}

/** Answers the n-th request with the n-th entry; a request past the end is an error. */
export function scriptedPolicy(steps: Array<CompletionResponse | MockPolicy>): MockPolicy {
  let next = 0;
  return (req) => {
    const step = steps[next++];
    if (step === undefined) throw new Error(`scriptedPolicy: no response scripted for request ${next}`);
    return typeof step === 'function' ? step(req) : step;
  };
}

import { afterEach, describe, expect, it } from 'vitest';
import {
  ChatCompletionsAdapter,
  completeWithRetry,
  createAdapter,
  ProviderFailure,
  ProviderHttpError,
  type CompletionRequest,
  type CompletionResponse,
  type RetryPolicy,
  type Turn,
} from '../src';
import { frame, modelRef, SYSTEM, text, TOOLS } from './helpers/fake-env';
import { startMockServer, type MockServer, type Reply } from './helpers/mock-server';

let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const POLICY: RetryPolicy = { requestTimeoutMs: 5000, maxRetries: 2, backoffBaseMs: 100, backoffMaxMs: 1000, retryAfterMaxMs: 60_000 };

const reasoningDetails = [{ type: 'reasoning.encrypted', data: 'opaque-blob', id: 'rd_1', format: 'anthropic-claude-v1', index: 0 }];
const observeCall = { id: 'call_a', type: 'function', function: { name: 'observe', arguments: '{}' } };

function completion(message: Record<string, unknown>, finish = 'tool_calls', model = 'qwen/qwen3.5-vl-72b'): Reply {
  return {
    json: {
      id: 'gen-1',
      object: 'chat.completion',
      model,
      choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }],
      usage: {
        prompt_tokens: 900,
        completion_tokens: 70,
        prompt_tokens_details: { cached_tokens: 600 },
        completion_tokens_details: { reasoning_tokens: 40 },
      },
    },
  };
}

const opening: Turn = { role: 'user', parts: [text('Begin.'), frame('f0')] };
const imageUrl = (id: string) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${frame(id).base64}` } });

function request(turns: Turn[], provider: 'openrouter' | 'xai' = 'openrouter', reasoning = 'provider-default'): CompletionRequest {
  const model = provider === 'xai' ? 'grok-4.7' : 'qwen/qwen3.5-vl-72b';
  return { model: modelRef(provider, model, reasoning), system: SYSTEM, turns, tools: TOOLS, maxOutputTokens: 1500 };
}

function followUp(res: CompletionResponse): Turn[] {
  return [
    opening,
    { role: 'assistant', text: res.text, toolCalls: res.toolCalls, providerState: res.providerState },
    { role: 'tool', results: [{ call: res.toolCalls[0]!, outcome: { parts: [text('speed 0 mph'), frame('f1')] } }] },
  ];
}

describe('ChatCompletionsAdapter', () => {
  it('maps the conversation for OpenRouter and replays tool calls and reasoning_details verbatim', async () => {
    server = await startMockServer([
      completion({ content: 'Looking first.', tool_calls: [observeCall], reasoning_details: reasoningDetails }),
      completion({ content: null, tool_calls: [{ id: 'call_b', type: 'function', function: { name: 'set_motion', arguments: '{"speedMph":' } }] }),
    ]);
    const adapter = new ChatCompletionsAdapter({
      provider: 'openrouter',
      apiKey: 'or-test',
      baseUrl: `${server.url}/api/v1`,
      appUrl: 'https://roadtest.example',
      appTitle: 'Road Test',
    });

    const first = await adapter.complete(request([opening], 'openrouter', 'low'));
    expect(first.text).toBe('Looking first.');
    expect(first.toolCalls).toEqual([{ id: 'call_a', name: 'observe', args: {} }]);
    expect(first.usage).toEqual({ inputTokens: 900, outputTokens: 70, cachedInputTokens: 600, reasoningTokens: 40 });
    expect(first.snapshot).toBe('qwen/qwen3.5-vl-72b');
    expect(first.stopReason).toBe('tool_calls');

    const r1 = server.requests[0]!;
    expect(r1.path).toBe('/api/v1/chat/completions');
    expect(r1.headers.authorization).toBe('Bearer or-test');
    expect(r1.headers['http-referer']).toBe('https://roadtest.example');
    expect(r1.headers['x-openrouter-title']).toBe('Road Test');
    expect(r1.headers['x-title']).toBe('Road Test');
    expect(r1.body).toEqual({
      model: 'qwen/qwen3.5-vl-72b',
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: [{ type: 'text', text: 'Begin.' }, imageUrl('f0')] },
      ],
      tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
      max_tokens: 1500,
      reasoning: { effort: 'low' },
    });

    const second = await adapter.complete(request(followUp(first)));
    expect(second.toolCalls).toEqual([{ id: 'call_b', name: 'set_motion', args: { _raw: '{"speedMph":' } }]);
    expect(server.requests[1]!.body.messages.slice(2)).toEqual([
      { role: 'assistant', content: 'Looking first.', tool_calls: [observeCall], reasoning_details: reasoningDetails },
      { role: 'tool', tool_call_id: 'call_a', content: 'speed 0 mph' },
      { role: 'user', content: [{ type: 'text', text: 'Frame from observe (call call_a):' }, imageUrl('f1')] },
    ]);
  });

  it('uses max_completion_tokens and reasoning_effort for xAI chat completions', async () => {
    server = await startMockServer([completion({ content: 'Ready.' }, 'stop', 'grok-4.7-0920')]);
    const adapter = createAdapter('xai', { api: 'chat-completions', apiKey: 'xai-test', baseUrl: `${server.url}/v1` });
    const res = await adapter.complete(request([{ role: 'user', parts: [text('Begin.')] }], 'xai', 'high'));
    expect(res).toMatchObject({ text: 'Ready.', toolCalls: [], snapshot: 'grok-4.7-0920', stopReason: 'stop' });
    const r = server.requests[0]!;
    expect(r.path).toBe('/v1/chat/completions');
    expect(r.body.messages[1]).toEqual({ role: 'user', content: 'Begin.' });
    expect(r.body.max_completion_tokens).toBe(1500);
    expect(r.body.max_tokens).toBeUndefined();
    expect(r.body.reasoning_effort).toBe('high');
  });

  it('turns an error object inside a 200 reply into a retryable HTTP error', async () => {
    server = await startMockServer([{ json: { error: { code: 429, message: 'Upstream rate limited' } } }]);
    const adapter = new ChatCompletionsAdapter({ provider: 'openrouter', apiKey: 'or-test', baseUrl: `${server.url}/api/v1` });
    const failure = adapter.complete(request([opening]));
    await expect(failure).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(failure).rejects.toMatchObject({ status: 429, retryable: true });
  });

  it('retries a 429 after retry-after, then succeeds', async () => {
    server = await startMockServer([{ status: 429, headers: { 'retry-after': '1' }, json: { error: { message: 'Too many requests' } } }, completion({ content: 'Ok.' }, 'stop')]);
    const adapter = new ChatCompletionsAdapter({ provider: 'openrouter', apiKey: 'or-test', baseUrl: `${server.url}/api/v1` });
    const waits: number[] = [];
    const result = await completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async (ms) => void waits.push(ms) });
    expect(result.response.text).toBe('Ok.');
    expect(waits).toEqual([1000]);
  });

  it('gives up after maxRetries on repeated 500s', async () => {
    const failure: Reply = { status: 500, json: { error: { message: 'Internal Server Error' } } };
    server = await startMockServer([failure, failure, failure]);
    const adapter = new ChatCompletionsAdapter({ provider: 'openrouter', apiKey: 'or-test', baseUrl: `${server.url}/api/v1` });
    const attempt = completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async () => {} });
    await expect(attempt).rejects.toBeInstanceOf(ProviderFailure);
    await expect(attempt).rejects.toMatchObject({ attempts: 3, status: 500 });
    expect(server.requests).toHaveLength(3);
  });
});

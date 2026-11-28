import { afterEach, describe, expect, it } from 'vitest';
import {
  completeWithRetry,
  createAdapter,
  OpenAIResponsesAdapter,
  ProviderFailure,
  pruneImages,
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

const reasoningItem = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'gAAAA-encrypted' };
const messageItem = {
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  phase: 'commentary',
  content: [{ type: 'output_text', text: 'Checking the road.', annotations: [] }],
};
const observeCall = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'observe', arguments: '{}', status: 'completed' };

function response(output: unknown[], extra: Record<string, unknown> = {}): Reply {
  return {
    json: {
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      model: 'gpt-6.2-astra-2026-10-01',
      output,
      usage: {
        input_tokens: 500,
        input_tokens_details: { cached_tokens: 400 },
        output_tokens: 80,
        output_tokens_details: { reasoning_tokens: 60 },
        total_tokens: 580,
      },
      ...extra,
    },
  };
}

const dataUrl = (id: string) => `data:image/png;base64,${frame(id).base64}`;
const opening: Turn = { role: 'user', parts: [text('Begin.'), frame('f0')] };

function request(turns: Turn[], reasoning = 'provider-default'): CompletionRequest {
  return { model: modelRef('openai', 'gpt-6.2-astra', reasoning), system: SYSTEM, turns, tools: TOOLS, maxOutputTokens: 2048 };
}

function followUp(res: CompletionResponse, frameId: string): Turn[] {
  return [
    opening,
    { role: 'assistant', text: res.text, toolCalls: res.toolCalls, providerState: res.providerState },
    { role: 'tool', results: [{ call: res.toolCalls[0]!, outcome: { parts: [text('speed 0 mph'), frame(frameId)] } }] },
  ];
}

describe('OpenAIResponsesAdapter', () => {
  it('sends a developer message, function tools and stateless options, then replays output items verbatim', async () => {
    server = await startMockServer([
      response([reasoningItem, messageItem, observeCall]),
      response([{ type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'set_motion', arguments: '{"speedMph": 10', status: 'completed' }]),
    ]);
    const adapter = new OpenAIResponsesAdapter({ apiKey: 'sk-test', baseUrl: server.url });

    const first = await adapter.complete(request([opening], 'high'));
    expect(first.text).toBe('Checking the road.');
    expect(first.toolCalls).toEqual([{ id: 'call_1', name: 'observe', args: {} }]);
    expect(first.usage).toEqual({ inputTokens: 500, outputTokens: 80, cachedInputTokens: 400, reasoningTokens: 60 });
    expect(first.snapshot).toBe('gpt-6.2-astra-2026-10-01');
    expect(first.stopReason).toBe('completed');

    const r1 = server.requests[0]!;
    expect(r1.path).toBe('/v1/responses');
    expect(r1.headers.authorization).toBe('Bearer sk-test');
    expect(r1.body).toEqual({
      model: 'gpt-6.2-astra',
      input: [
        { role: 'developer', content: SYSTEM },
        { role: 'user', content: [{ type: 'input_text', text: 'Begin.' }] },
        { role: 'user', content: [{ type: 'input_image', image_url: dataUrl('f0') }] },
      ],
      store: false,
      include: ['reasoning.encrypted_content'],
      max_output_tokens: 2048,
      tools: TOOLS.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false })),
      reasoning: { effort: 'high' },
    });

    const second = await adapter.complete(request(followUp(first, 'f1')));
    expect(second.toolCalls).toEqual([{ id: 'call_2', name: 'set_motion', args: { _raw: '{"speedMph": 10' } }]);
    expect(server.requests[1]!.body.input).toEqual([
      { role: 'developer', content: SYSTEM },
      { role: 'user', content: [{ type: 'input_text', text: 'Begin.' }] },
      { role: 'user', content: [{ type: 'input_image', image_url: dataUrl('f0') }] },
      reasoningItem,
      messageItem,
      observeCall,
      { type: 'function_call_output', call_id: 'call_1', output: 'speed 0 mph' },
      { role: 'user', content: [{ type: 'input_text', text: 'Frame from observe (call call_1):' }, { type: 'input_image', image_url: dataUrl('f1') }] },
    ]);
  });

  it('deletes pruned frames as whole items instead of editing earlier items', async () => {
    server = await startMockServer([response([reasoningItem, observeCall]), response([])]);
    const adapter = new OpenAIResponsesAdapter({ apiKey: 'sk-test', baseUrl: server.url });
    const first = await adapter.complete(request([opening]));
    await adapter.complete(request(pruneImages(followUp(first, 'f1'), 1).turns));
    const input = server.requests[1]!.body.input;
    expect(input).toEqual([
      { role: 'developer', content: SYSTEM },
      { role: 'user', content: [{ type: 'input_text', text: 'Begin.' }] },
      reasoningItem,
      observeCall,
      { type: 'function_call_output', call_id: 'call_1', output: 'speed 0 mph' },
      { role: 'user', content: [{ type: 'input_text', text: 'Frame from observe (call call_1):' }, { type: 'input_image', image_url: dataUrl('f1') }] },
    ]);
  });

  it("can put frames inside function_call_output, as the docs allow", async () => {
    server = await startMockServer([response([observeCall]), response([])]);
    const adapter = new OpenAIResponsesAdapter({ apiKey: 'sk-test', baseUrl: server.url, frames: 'output', imageDetail: 'high' });
    const first = await adapter.complete(request([opening]));
    await adapter.complete(request(followUp(first, 'f1')));
    const input = server.requests[1]!.body.input;
    expect(input[1]).toEqual({
      role: 'user',
      content: [{ type: 'input_text', text: 'Begin.' }, { type: 'input_image', image_url: dataUrl('f0'), detail: 'high' }],
    });
    expect(input.at(-1)).toEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: [{ type: 'input_text', text: 'speed 0 mph' }, { type: 'input_image', image_url: dataUrl('f1'), detail: 'high' }],
    });
  });

  it('serves xAI through the same Responses API with a system message', async () => {
    server = await startMockServer([response([observeCall], { model: 'grok-4.7-0920' })]);
    const adapter = createAdapter('xai', { apiKey: 'xai-test', baseUrl: `${server.url}/v1` });
    expect(adapter.id).toBe('xai');
    const res = await adapter.complete({ ...request([opening]), model: modelRef('xai', 'grok-4.7') });
    expect(res.snapshot).toBe('grok-4.7-0920');
    const r = server.requests[0]!;
    expect(r.path).toBe('/v1/responses');
    expect(r.headers.authorization).toBe('Bearer xai-test');
    expect(r.body.input[0]).toEqual({ role: 'system', content: SYSTEM });
    expect(r.body.store).toBe(false);
  });

  it('retries a 429 after retry-after-ms, then succeeds', async () => {
    server = await startMockServer([
      { status: 429, headers: { 'retry-after-ms': '250' }, json: { error: { message: 'Rate limit reached', type: 'requests' } } },
      response([observeCall]),
    ]);
    const adapter = new OpenAIResponsesAdapter({ apiKey: 'sk-test', baseUrl: server.url });
    const waits: number[] = [];
    const result = await completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async (ms) => void waits.push(ms) });
    expect(result.attempts).toBe(2);
    expect(waits).toEqual([250]);
  });

  it('gives up after maxRetries on repeated 500s', async () => {
    const failure: Reply = { status: 500, json: { error: { message: 'The server had an error', type: 'server_error' } } };
    server = await startMockServer([failure, failure, failure]);
    const adapter = new OpenAIResponsesAdapter({ apiKey: 'sk-test', baseUrl: server.url });
    const attempt = completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async () => {}, random: () => 0 });
    await expect(attempt).rejects.toBeInstanceOf(ProviderFailure);
    await expect(attempt).rejects.toThrow(/HTTP 500.*server_error.*3 attempts/);
    expect(server.requests).toHaveLength(3);
  });
});

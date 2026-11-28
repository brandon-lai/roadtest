import { afterEach, describe, expect, it } from 'vitest';
import {
  AnthropicAdapter,
  completeWithRetry,
  OMITTED_FRAME_TEXT,
  ProviderFailure,
  pruneImages,
  runsPrefixCheck,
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

function message(content: unknown[], stopReason = 'tool_use'): Reply {
  return {
    json: {
      id: 'msg_01',
      type: 'message',
      role: 'assistant',
      model: 'claude-fable-5-2-20261101',
      content,
      stop_reason: stopReason,
      usage: {
        input_tokens: 100,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 300,
        output_tokens: 50,
        output_tokens_details: { thinking_tokens: 30 },
      },
    },
  };
}

const imageBlock = (id: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: frame(id).base64 } });
const thinking1 = { type: 'thinking', thinking: '', signature: 'sig-one' };
const thinking2 = { type: 'thinking', thinking: '', signature: 'sig-two' };
const observe1 = { type: 'tool_use', id: 'toolu_1', name: 'observe', input: {} };
const observe2 = { type: 'tool_use', id: 'toolu_2', name: 'observe', input: {} };

function request(turns: Turn[], model = 'claude-fable-5-2', reasoning = 'provider-default'): CompletionRequest {
  return { model: modelRef('anthropic', model, reasoning), system: SYSTEM, turns, tools: TOOLS, maxOutputTokens: 1024 };
}

function assistant(res: CompletionResponse): Turn {
  return { role: 'assistant', text: res.text, toolCalls: res.toolCalls, providerState: res.providerState };
}

function observed(res: CompletionResponse, id: string): Turn {
  return { role: 'tool', results: [{ call: res.toolCalls[0]!, outcome: { parts: [text(`${id}: speed 0 mph`), frame(id)] } }] };
}

describe('AnthropicAdapter', () => {
  it('maps turns, tools and frames to the Messages API and replays reply content verbatim', async () => {
    server = await startMockServer([
      message([thinking1, { type: 'text', text: 'Checking mirrors.' }, observe1]),
      message([{ type: 'tool_use', id: 'toolu_2', name: 'set_motion', input: { speedMph: 10 } }]),
    ]);
    const adapter = new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url });
    const opening: Turn = { role: 'user', parts: [text('Begin.'), frame('f0')] };

    const first = await adapter.complete(request([opening], 'claude-fable-5-2', 'high'));
    expect(first.text).toBe('Checking mirrors.');
    expect(first.toolCalls).toEqual([{ id: 'toolu_1', name: 'observe', args: {} }]);
    expect(first.usage).toEqual({ inputTokens: 420, outputTokens: 50, cachedInputTokens: 300, reasoningTokens: 30 });
    expect(first.snapshot).toBe('claude-fable-5-2-20261101');
    expect(first.stopReason).toBe('tool_use');

    const r1 = server.requests[0]!;
    expect(r1.path).toBe('/v1/messages');
    expect(r1.headers['x-api-key']).toBe('sk-ant-test');
    expect(r1.headers['anthropic-version']).toBe('2026-10-21');
    expect(r1.headers['content-type']).toBe('application/json');
    expect(r1.body.model).toBe('claude-fable-5-2');
    expect(r1.body.max_tokens).toBe(1024);
    expect(r1.body.output_config).toEqual({ effort: 'high' });
    expect(r1.body.system).toEqual([{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }]);
    expect(r1.body.tools).toEqual(TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })));
    expect(r1.body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Begin.' }, imageBlock('f0')] }]);

    const second = await adapter.complete(request([opening, assistant(first), observed(first, 'f1')]));
    expect(second.toolCalls).toEqual([{ id: 'toolu_2', name: 'set_motion', args: { speedMph: 10 } }]);
    const r2 = server.requests[1]!;
    expect(r2.body.output_config).toBeUndefined();
    expect(r2.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Begin.' }, imageBlock('f0')] },
      { role: 'assistant', content: [thinking1, { type: 'text', text: 'Checking mirrors.' }, observe1] },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'f1: speed 0 mph' }, imageBlock('f1')] }],
      },
    ]);
  });

  it('drops only the thinking whose prefix image pruning changed, and caches the stable prefix', async () => {
    server = await startMockServer([
      message([thinking1, { type: 'text', text: 'Looking.' }, observe1]),
      message([thinking2, observe2]),
      message([{ type: 'text', text: 'Done.' }], 'end_turn'),
      message([{ type: 'text', text: 'Done.' }], 'end_turn'),
    ]);
    const adapter = new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url });
    const opening: Turn = { role: 'user', parts: [text('Begin.'), frame('f0')] };
    const first = await adapter.complete(request([opening]));
    const turns2 = [opening, assistant(first), observed(first, 'f1')];

    // keepImages 1: the opening frame becomes a placeholder, so reply 1's thinking is stale.
    const second = await adapter.complete(request(pruneImages(turns2, 1).turns));
    const sent2 = server.requests[1]!.body.messages;
    expect(sent2[0].content).toEqual([
      { type: 'text', text: 'Begin.' },
      { type: 'text', text: OMITTED_FRAME_TEXT, cache_control: { type: 'ephemeral' } },
    ]);
    expect(sent2[1].content).toEqual([{ type: 'text', text: 'Looking.' }, observe1]);

    // keepImages 2 keeps f1 and f2: reply 1 is still stale, reply 2 was produced after the same prefix and keeps its thinking.
    const turns3 = [...turns2, assistant(second), observed(second, 'f2')];
    await adapter.complete(request(pruneImages(turns3, 2).turns));
    const sent3 = server.requests[2]!.body.messages;
    expect(sent3[1].content).toEqual([{ type: 'text', text: 'Looking.' }, observe1]);
    expect(sent3[3].content).toEqual([thinking2, observe2]);
    // Everything before the oldest surviving image (f1, in message 2) is stable: breakpoint on the last user block before it.
    expect(sent3[0].content.at(-1)).toEqual({ type: 'text', text: OMITTED_FRAME_TEXT, cache_control: { type: 'ephemeral' } });
    expect(JSON.stringify(sent3.slice(1))).not.toContain('cache_control');

    // Claude Opus 5 does not run the prefix check, so its thinking is always sent back.
    await adapter.complete(request(pruneImages(turns3, 2).turns, 'claude-opus-5'));
    const sent4 = server.requests[3]!.body.messages;
    expect(sent4[1].content).toEqual([thinking1, { type: 'text', text: 'Looking.' }, observe1]);
    expect(sent4[3].content).toEqual([thinking2, observe2]);
  });

  it('leaves out an empty refusal reply and merges the user messages around it', async () => {
    server = await startMockServer([message([], 'refusal'), message([{ type: 'text', text: 'Continuing.' }], 'end_turn')]);
    const adapter = new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url, promptCaching: false });
    const opening: Turn = { role: 'user', parts: [text('Begin.')] };
    const refused = await adapter.complete(request([opening]));
    expect(refused).toMatchObject({ text: '', toolCalls: [], stopReason: 'refusal' });
    await adapter.complete(request([opening, assistant(refused), { role: 'user', parts: [text('Continue.')] }]));
    expect(server.requests[1]!.body.system).toBe(SYSTEM);
    expect(server.requests[1]!.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Begin.' }, { type: 'text', text: 'Continue.' }] },
    ]);
  });

  it('knows which models run the preserved-thinking prefix check', () => {
    expect(runsPrefixCheck('claude-fable-5-2')).toBe(true);
    expect(runsPrefixCheck('claude-mythos-5-1')).toBe(true);
    expect(runsPrefixCheck('claude-sonnet-5-5')).toBe(true);
    expect(runsPrefixCheck('claude-haiku-5-5')).toBe(true);
    expect(runsPrefixCheck('claude-opus-6')).toBe(true);
    expect(runsPrefixCheck('claude-fable-5')).toBe(false);
    expect(runsPrefixCheck('claude-opus-5')).toBe(false);
    expect(runsPrefixCheck('claude-sonnet-4-5-20250929')).toBe(false);
    expect(runsPrefixCheck('claude-opus-4-20250514')).toBe(false);
    expect(runsPrefixCheck('some-alias')).toBe(true);
  });

  it('retries a 429 after its retry-after header, then succeeds', async () => {
    server = await startMockServer([
      { status: 429, headers: { 'retry-after': '2' }, json: { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } } },
      message([observe1]),
    ]);
    const adapter = new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url });
    const waits: number[] = [];
    const reasons: string[] = [];
    const result = await completeWithRetry(adapter, request([{ role: 'user', parts: [text('Begin.')] }]), {
      policy: POLICY,
      sleep: async (ms) => void waits.push(ms),
      onRetry: (n) => reasons.push(n.reason),
    });
    expect(result.attempts).toBe(2);
    expect(result.response.toolCalls).toHaveLength(1);
    expect(waits).toEqual([2000]);
    expect(reasons[0]).toContain('HTTP 429');
    expect(reasons[0]).toContain('slow down');
    expect(server.requests).toHaveLength(2);
  });

  it('gives up after maxRetries on repeated 500s', async () => {
    const overloaded: Reply = { status: 500, json: { type: 'error', error: { type: 'api_error', message: 'internal' } } };
    server = await startMockServer([overloaded, overloaded, overloaded]);
    const adapter = new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url });
    const waits: number[] = [];
    const attempt = completeWithRetry(adapter, request([{ role: 'user', parts: [text('Begin.')] }]), {
      policy: POLICY,
      sleep: async (ms) => void waits.push(ms),
      random: () => 0,
    });
    await expect(attempt).rejects.toBeInstanceOf(ProviderFailure);
    await expect(attempt).rejects.toMatchObject({ attempts: 3, status: 500 });
    expect(waits).toEqual([100, 200]);
    expect(server.requests).toHaveLength(3);
  });
});

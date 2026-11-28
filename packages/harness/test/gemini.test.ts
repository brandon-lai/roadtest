import { afterEach, describe, expect, it } from 'vitest';
import {
  completeWithRetry,
  GEMINI_SKIP_SIGNATURE,
  GeminiAdapter,
  ProviderFailure,
  toGeminiSchema,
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

function generated(parts: unknown[], extra: Record<string, unknown> = {}): Reply {
  return {
    json: {
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 700, candidatesTokenCount: 40, thoughtsTokenCount: 120, totalTokenCount: 1160 },
      modelVersion: 'gemini-4-hydrogen-001',
      responseId: 'resp-1',
      ...extra,
    },
  };
}

const inline = (id: string) => ({ inlineData: { mimeType: 'image/png', data: frame(id).base64 } });
const opening: Turn = { role: 'user', parts: [text('Begin.'), frame('f0')] };
const modelParts = [
  { text: 'Let me look.' },
  { functionCall: { name: 'observe', args: {}, id: 'fc-1' }, thoughtSignature: 'sig-1' },
];

function request(turns: Turn[], model = 'gemini-4-hydrogen', reasoning = 'provider-default'): CompletionRequest {
  return { model: modelRef('google', model, reasoning), system: SYSTEM, turns, tools: TOOLS, maxOutputTokens: 1024 };
}

function followUp(res: CompletionResponse): Turn[] {
  return [
    opening,
    { role: 'assistant', text: res.text, toolCalls: res.toolCalls, providerState: res.providerState },
    { role: 'tool', results: res.toolCalls.map((call, i) => ({ call, outcome: { parts: [text(`result ${i}`), frame(`f${i + 1}`)] } })) },
  ];
}

describe('GeminiAdapter', () => {
  it('maps to generateContent and replays model parts with their thought signatures', async () => {
    server = await startMockServer([generated(modelParts), generated([{ text: 'Moving off.', thoughtSignature: 'sig-2' }])]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });

    const first = await adapter.complete(request([opening], 'gemini-4-hydrogen', 'low'));
    expect(first.text).toBe('Let me look.');
    expect(first.toolCalls).toEqual([{ id: 'fc-1', name: 'observe', args: {} }]);
    expect(first.usage).toEqual({ inputTokens: 1000, outputTokens: 160, cachedInputTokens: 700, reasoningTokens: 120 });
    expect(first.snapshot).toBe('gemini-4-hydrogen-001');
    expect(first.stopReason).toBe('STOP');

    const r1 = server.requests[0]!;
    expect(r1.path).toBe('/v1beta/models/gemini-4-hydrogen:generateContent');
    expect(r1.headers['x-goog-api-key']).toBe('AIza-test');
    expect(r1.body.systemInstruction).toEqual({ parts: [{ text: SYSTEM }] });
    expect(r1.body.contents).toEqual([{ role: 'user', parts: [{ text: 'Begin.' }, inline('f0')] }]);
    expect(r1.body.generationConfig).toEqual({ maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'low' } });
    const declarations = r1.body.tools[0].functionDeclarations;
    expect(declarations.map((d: { name: string }) => d.name)).toEqual(TOOLS.map((t) => t.name));
    expect(declarations[1]).toEqual({
      name: 'set_motion',
      description: TOOLS[1]!.description,
      parameters: {
        type: 'object',
        properties: {
          speedMph: { type: 'number', description: 'Target speed in mph.', minimum: 0, maximum: 70 },
          steer: { type: 'number', nullable: true, description: 'Steering, -1 full left to 1 full right.', minimum: -1, maximum: 1 },
        },
        required: ['speedMph'],
      },
    });
    expect(JSON.stringify(declarations)).not.toContain('additionalProperties');

    await adapter.complete(request(followUp(first)));
    expect(server.requests[1]!.body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Begin.' }, inline('f0')] },
      { role: 'model', parts: modelParts },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'observe',
              id: 'fc-1',
              response: { output: 'result 0' },
              parts: [{ inlineData: { mimeType: 'image/png', data: frame('f1').base64, displayName: 'f1' } }],
            },
          },
        ],
      },
    ]);
  });

  it('synthesises call ids when the API sends none and does not echo them back', async () => {
    const parallel = [
      { functionCall: { name: 'observe', args: {} }, thoughtSignature: 'sig-p' },
      { functionCall: { name: 'set_signal', args: { signal: 'right' } } },
    ];
    server = await startMockServer([generated(parallel), generated([{ text: 'ok' }])]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });
    const first = await adapter.complete(request([opening]));
    expect(first.toolCalls).toEqual([
      { id: 'gemini_1_0', name: 'observe', args: {} },
      { id: 'gemini_1_1', name: 'set_signal', args: { signal: 'right' } },
    ]);
    await adapter.complete(request(followUp(first)));
    const [model, results] = server.requests[1]!.body.contents.slice(1);
    expect(model).toEqual({ role: 'model', parts: parallel });
    expect(results.parts.map((p: { functionResponse: Record<string, unknown> }) => Object.keys(p.functionResponse).sort())).toEqual([
      ['name', 'parts', 'response'],
      ['name', 'parts', 'response'],
    ]);
  });

  it('sends frames as inlineData parts after the function responses for Gemini 2.x', async () => {
    server = await startMockServer([generated(modelParts), generated([{ text: 'ok' }])]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });
    const first = await adapter.complete(request([opening], 'gemini-2.5-flash'));
    await adapter.complete(request(followUp(first), 'gemini-2.5-flash'));
    expect(server.requests[1]!.body.contents[2]).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { name: 'observe', id: 'fc-1', response: { output: 'result 0' } } },
        { text: 'Frame from observe (call fc-1):' },
        inline('f1'),
      ],
    });
  });

  it('marks tool calls it reconstructs without provider state with the documented dummy signature', async () => {
    server = await startMockServer([generated([{ text: 'ok' }])]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });
    const call = { id: 'c1', name: 'observe', args: {} };
    await adapter.complete(
      request([opening, { role: 'assistant', text: '', toolCalls: [call] }, { role: 'tool', results: [{ call, outcome: { parts: [text('r')] } }] }]),
    );
    expect(server.requests[0]!.body.contents[1]).toEqual({
      role: 'model',
      parts: [{ functionCall: { name: 'observe', args: {}, id: 'c1' }, thoughtSignature: GEMINI_SKIP_SIGNATURE }],
    });
  });

  it('reduces JSON Schema to the subset Gemini accepts', () => {
    expect(
      toGeminiSchema({
        type: 'object',
        additionalProperties: false,
        properties: { gear: { enum: [1, 2, 3], description: 'Gear.' }, mode: { type: 'string', enum: ['eco', 'sport'] } },
        required: ['gear', 'missing'],
      }),
    ).toEqual({
      type: 'object',
      properties: { gear: { type: 'integer', description: 'Gear. Allowed values: 1, 2, 3.' }, mode: { type: 'string', enum: ['eco', 'sport'] } },
      required: ['gear'],
    });
  });

  it('retries a 429 after the RetryInfo delay in its body, then succeeds', async () => {
    server = await startMockServer([
      {
        status: 429,
        json: {
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded',
            details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '1.5s' }],
          },
        },
      },
      generated(modelParts),
    ]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });
    const waits: number[] = [];
    const result = await completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async (ms) => void waits.push(ms) });
    expect(result.response.toolCalls).toHaveLength(1);
    expect(waits).toEqual([1500]);
  });

  it('gives up after maxRetries on repeated 500s', async () => {
    const failure: Reply = { status: 500, json: { error: { code: 500, status: 'INTERNAL', message: 'Internal error' } } };
    server = await startMockServer([failure, failure, failure]);
    const adapter = new GeminiAdapter({ apiKey: 'AIza-test', baseUrl: server.url });
    const attempt = completeWithRetry(adapter, request([opening]), { policy: POLICY, sleep: async () => {} });
    await expect(attempt).rejects.toBeInstanceOf(ProviderFailure);
    await expect(attempt).rejects.toThrow(/HTTP 500: INTERNAL: Internal error \(3 attempts\)/);
    expect(server.requests).toHaveLength(3);
  });
});

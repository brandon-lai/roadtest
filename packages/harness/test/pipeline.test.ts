import { afterEach, describe, expect, it } from 'vitest';
import { AnthropicAdapter, runAgent, type TranscriptEvent } from '../src';
import { FakeEnv, modelRef } from './helpers/fake-env';
import { startMockServer, type MockServer, type Reply } from './helpers/mock-server';

let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function toolUse(name: string, id: string, delayMs?: number): Reply {
  return {
    delayMs,
    json: {
      id: `msg_${id}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5-20261015',
      content: [{ type: 'tool_use', id, name, input: name === 'set_motion' ? { speedMph: 5 } : {} }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  };
}

describe('runAgent over HTTP', () => {
  it('aborts the in-flight HTTP request when the environment finishes', async () => {
    server = await startMockServer([toolUse('observe', 'toolu_1'), toolUse('set_motion', 'toolu_2', 10_000)]);
    const env = new FakeEnv();
    const started = Date.now();
    const result = await runAgent({
      adapter: new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url }),
      model: modelRef('anthropic', 'claude-sonnet-5-5'),
      env,
      onEvent: (e) => {
        if (e.kind === 'request' && e.turn === 2) setTimeout(() => env.finish(), 50);
      },
    });
    expect(result.stop).toBe('environment');
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.snapshot).toBe('claude-sonnet-5-5-20261015');
    expect(env.executed.map((c) => c.name)).toEqual(['observe']);
  });

  it('retries a request that exceeds requestTimeoutMs', async () => {
    server = await startMockServer([toolUse('observe', 'toolu_slow', 2_000), toolUse('observe', 'toolu_1')]);
    const env = new FakeEnv();
    const events: TranscriptEvent[] = [];
    const result = await runAgent({
      adapter: new AnthropicAdapter({ apiKey: 'sk-ant-test', baseUrl: server.url }),
      model: modelRef('anthropic', 'claude-sonnet-5-5'),
      env,
      limits: { requestTimeoutMs: 100, maxRetries: 1, maxTurns: 1 },
      sleep: async () => {},
      onEvent: (e) => events.push(e),
    });
    expect(events.filter((e) => e.kind === 'retry').map((e) => e.kind === 'retry' && e.reason)).toEqual(['timeout after 100ms']);
    expect(env.executed.map((c) => c.id)).toEqual(['toolu_1']);
    expect(result.stop).toBe('turn_limit');
    expect(server.requests).toHaveLength(2);
  });
});

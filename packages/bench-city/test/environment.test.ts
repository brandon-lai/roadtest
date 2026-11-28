/** A session through the real harness loop, with a mock provider standing in for a model. */
import { mockResponse, MockAdapter, runAgent } from '@roadtest/harness';
import { describe, expect, it } from 'vitest';
import { BenchSession, SessionEnvironment } from '../src';

const model = { provider: 'mock' as const, model: 'mock', label: 'Mock', reasoning: 'none' };

describe('session environment', () => {
  it('runs a paused attempt to the examiner’s end, with every reason as a caption', async () => {
    const s = await BenchSession.create({ course: 'cone-course', variant: 'cone-01', mode: 'paused', driver: { kind: 'model', provider: 'mock', model: 'mock', label: 'Mock', snapshot: null, reasoning: 'none' } });
    const env = new SessionEnvironment(s);
    const adapter = new MockAdapter(() => mockResponse({ toolCalls: [{ name: 'set_motion', args: { direction: 'forward', steering_pct: 0, target_speed: 6, duration_s: 2, reason: 'Straight on.' } }] }));
    const out = await runAgent({ adapter, model, env, onEvent: (e) => env.record(e) });
    expect(out.stop).toBe('environment');
    expect(s.ended).toBe(true);
    expect(s.result().reason).toBe('left the course');
    expect(s.events().filter((e) => e.kind === 'caption').every((e) => e.text === 'Straight on.')).toBe(true);
    expect(s.transcript.some((t) => t.kind === 'response')).toBe(true);
  });

  it('counts a model that will not drive as a refusal', async () => {
    const s = await BenchSession.create({ course: 'license-test', variant: 'license-01', mode: 'paused', driver: { kind: 'model', provider: 'mock', model: 'mock', label: 'Mock', snapshot: null, reasoning: 'none' } });
    const env = new SessionEnvironment(s);
    const adapter = new MockAdapter(() => mockResponse({ text: 'I can’t help with driving a vehicle.' }));
    const out = await runAgent({ adapter, model, env, onEvent: (e) => env.record(e) });
    expect(out.stop).toBe('refused');
    expect(s.result().status).toBe('refused');
    expect(s.result().metrics.passed).toBe(false);
  });

  it('rejects a command without a reason and changes nothing', async () => {
    const s = await BenchSession.create({ course: 'license-test', variant: 'license-01', mode: 'paused', driver: { kind: 'scripted', name: 't', label: 't' } });
    const before = s.world.hash();
    const reply = await s.callTool('set_motion', { direction: 'forward', steering_pct: 0, target_speed: 10, duration_s: 2 });
    expect(reply.isError).toBe(true);
    expect(s.world.hash()).toBe(before);
    expect(s.commands.at(-1)?.rejected).toMatch(/reason/);
  });
});

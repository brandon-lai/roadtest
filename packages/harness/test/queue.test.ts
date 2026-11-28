import { describe, expect, it } from 'vitest';
import { ProviderQueue } from '../src';

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('ProviderQueue', () => {
  it('runs at most the configured number of jobs per provider, starting them in FIFO order', async () => {
    const queue = new ProviderQueue({ concurrency: { openai: 2 } });
    const started: number[] = [];
    const gates = Array.from({ length: 5 }, gate);
    const runs = gates.map((g, i) =>
      queue.run('openai', async () => {
        started.push(i);
        await g.promise;
        return i;
      }),
    );
    let mockRan = false;
    const other = queue.run('mock', async () => void (mockRan = true));
    await settle();
    expect(started).toEqual([0, 1]);
    expect(queue.stats('openai')).toEqual({ running: 2, waiting: 3, exclusiveRunning: false });
    expect(mockRan).toBe(true);

    gates[1]!.open();
    await runs[1];
    await settle();
    expect(started).toEqual([0, 1, 2]);

    gates[0]!.open();
    gates[2]!.open();
    await settle();
    expect(started).toEqual([0, 1, 2, 3, 4]);
    gates[3]!.open();
    gates[4]!.open();
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3, 4]);
    await other;
    expect(queue.stats('openai')).toEqual({ running: 0, waiting: 0, exclusiveRunning: false });
  });

  it('gives an exclusive job its provider to itself and holds later jobs behind it', async () => {
    const queue = new ProviderQueue({ concurrency: { anthropic: 3, google: 1 } });
    const log: string[] = [];
    const job = (name: string, g: ReturnType<typeof gate>) => async () => {
      log.push(`start ${name}`);
      await g.promise;
      log.push(`end ${name}`);
    };
    const [a, b, e, c, g] = [gate(), gate(), gate(), gate(), gate()];
    const runA = queue.run('anthropic', job('a', a));
    const runB = queue.run('anthropic', job('b', b));
    const runE = queue.run('anthropic', job('e', e), { exclusive: true });
    const runC = queue.run('anthropic', job('c', c));
    const runG = queue.run('google', job('g', g));
    await settle();
    // A free slot remains, but c may not overtake the exclusive job queued before it.
    expect(log).toEqual(['start a', 'start b', 'start g']);

    a.open();
    await runA;
    await settle();
    expect(log).not.toContain('start e');

    b.open();
    await runB;
    await settle();
    expect(log.at(-1)).toBe('start e');
    expect(queue.stats('anthropic')).toEqual({ running: 1, waiting: 1, exclusiveRunning: true });

    e.open();
    await runE;
    await settle();
    expect(log.at(-1)).toBe('start c');
    c.open();
    g.open();
    await Promise.all([runC, runG]);
  });

  it('releases the slot when a job fails', async () => {
    const queue = new ProviderQueue({ defaultConcurrency: 1 });
    const failing = queue.run('xai', async () => {
      throw new Error('boom');
    });
    const next = queue.run('xai', async () => 'next');
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('next');
    expect(queue.stats('xai').running).toBe(0);
  });
});

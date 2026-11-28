/** Same seed + same command log = same run, checked by state hashes. */
import { describe, expect, it } from 'vitest';
import { BenchSession, driveScripted, resimulate } from '../src';

describe('replay', () => {
  it('re-simulates a scripted license run with every state hash matching', async () => {
    const s = await BenchSession.create({ course: 'license-test', variant: 'license-03', mode: 'paused', driver: { kind: 'scripted', name: 'careful', label: 'Careful' } });
    await driveScripted(s);
    const meta = s.meta();
    expect(meta.hashes.length).toBeGreaterThan(50);
    const check = await resimulate(meta, s.commands);
    expect(check.verified).toBe(true);
    expect(check.session.world.hash()).toBe(s.world.hash());
    expect(check.session.result()).toEqual(s.result());
  });

  it('re-simulates a real-time keyboard drive exactly, however the frames fell', async () => {
    const s = await BenchSession.create({ course: 'license-test', variant: 'license-01', mode: 'realtime', driver: { kind: 'human', label: 'You', delayS: 0 } });
    // An uneven wall clock, as a browser's animation frames are.
    let now = 1000;
    s.startRealtime(now);
    const press = (throttle: number, steer: number, signal: string) => s.apply({ step: 0, tool: 'control', args: { throttle, brake: 0, reverse: false, steer, signal } });
    press(0, 0, 'left');
    for (let i = 0; i < 400 && !s.ended; i++) {
      now += 9 + ((i * 7) % 23);
      if (i === 60) s.apply({ step: 0, tool: 'observe', args: { view: 'left' } });
      if (i === 90) press(0.6, -18, 'left');
      if (i === 160) press(0.5, 0, 'off');
      if (i === 300) press(0, 0, 'off');
      s.tickRealtime(now);
    }
    s.stop('failed', 'ended the test early');
    const check = await resimulate(s.meta(), s.commands);
    expect(check.verified).toBe(true);
    expect(check.session.world.hash()).toBe(s.world.hash());
  });

  it('notices when a recorded command has been changed', async () => {
    const s = await BenchSession.create({ course: 'cone-course', variant: 'cone-01', mode: 'paused', driver: { kind: 'scripted', name: 'careful', label: 'Careful' } });
    await driveScripted(s);
    const commands = s.commands.map((c) => ({ ...c, args: { ...c.args } }));
    const i = commands.findIndex((c, k) => k > 20 && c.tool === 'set_motion');
    commands[i]!.args.steering_pct = Number(commands[i]!.args.steering_pct) + 40;
    const check = await resimulate(s.meta(), commands);
    expect(check.verified).toBe(false);
    expect(check.mismatchAt).toBeGreaterThan(commands[i]!.step);
  });
});

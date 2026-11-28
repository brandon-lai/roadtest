/**
 * Clips: a 15 to 30 second vertical video per run, for X and YouTube Shorts.
 * The run is re-simulated (never recorded), drawn frame by frame in the
 * headless page at 270 x 480 pixel-art resolution, and ffmpeg scales it up 4x
 * with hard edges.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { CommandRecord, EventRecord, FrameRecord, RunMeta } from '@roadtest/runlog';
import { buildReplay, latestAt, sceneAt } from '@roadtest/replay';
import type { ClipOverlay, Renderer } from './renderer';

const FPS = 30;
/** Clips are 15 to 30 s, for X and YouTube Shorts. */
const MIN_S = 15;

function clock(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The window worth watching: the run-up to a critical error, or the first turn of a pass. */
export function clipWindow(duration: number, events: EventRecord[]): [number, number] {
  const len = Math.min(duration, 20);
  const crit = events.find((e) => e.kind === 'mark' && e.critical);
  let start: number;
  if (crit) start = crit.t - 16;
  else {
    const turn = events.find((e) => e.kind === 'direction' && /turn/i.test(e.text));
    start = (turn?.t ?? 0) - 3;
  }
  start = Math.max(0, Math.min(start, duration - len));
  return [start, start + len];
}

/** The moment a poster shows: just after the critical error, or the middle of the clip. */
export function posterTime(events: EventRecord[], t0: number, t1: number): number {
  const crit = events.find((e) => e.kind === 'mark' && e.critical);
  const t = crit ? crit.t + 0.4 : (t0 + t1) / 2;
  return Math.max(t0, Math.min(t1, t));
}

export async function makeClip(renderer: Renderer, runDir: string, outFile: string, log: (s: string) => void = console.log, opts: { posterOnly?: boolean } = {}): Promise<void> {
  const read = async <T>(n: string) => JSON.parse(await readFile(`${runDir}/${n}`, 'utf8')) as T;
  const meta = await read<RunMeta>('meta.json');
  const data = { meta, commands: await read<CommandRecord[]>('commands.json'), events: await read<EventRecord[]>('events.json'), frames: await read<FrameRecord[]>('frames.json') };
  const replay = await buildReplay(data, 2);
  if (!replay.verified) throw new Error(`${meta.runId}: replay diverged at step ${replay.mismatchAt}; not clipping a run that does not reproduce`);
  const [t0, t1] = clipWindow(replay.duration, data.events);
  const page = await renderer.page();
  await page.open(meta.course as 'license-test' | 'cone-course', meta.variant);
  await mkdir(outFile.slice(0, outFile.lastIndexOf('/')), { recursive: true });
  const frameCache = new Map<string, string>();
  const loggedFrame = async (t: number): Promise<string | null> => {
    const f = latestAt(data.frames, t);
    if (!f) return null;
    if (!frameCache.has(f.id)) frameCache.set(f.id, existsSync(`${runDir}/${f.file}`) ? (await readFile(`${runDir}/${f.file}`)).toString('base64') : '');
    return frameCache.get(f.id) || null;
  };
  const title = meta.driver.label;
  const overlay = async (t: number, label: string | null = null): Promise<ClipOverlay> => {
    const cap = latestAt(replay.captions, t);
    const dir = latestAt(replay.directions, t);
    const mark = latestAt(replay.marks.filter((m) => m.kind === 'mark'), t);
    return {
      title,
      subtitle: label ?? subtitle,
      caption: cap && t - cap.t < 6 ? cap.text : null,
      direction: dir && t - dir.t < 5 ? dir.text : null,
      mark: mark && t - mark.t < 5 ? { text: `${mark.critical ? 'Critical' : 'Marked'}: ${mark.text}`, critical: !!mark.critical } : null,
      clock: clock(t),
      frame: isModel ? await loggedFrame(t) : null,
    };
  };
  const num = Number(meta.variant.split('-').pop());
  const subtitle = `${meta.course === 'cone-course' ? 'Cone course' : 'Route'} ${num}, ${meta.mode === 'realtime' ? 'real time' : 'paused'}`;
  const isModel = meta.driver.kind === 'model';
  let lastPng: Buffer | null = null;
  // A run shorter than a clip gets a slow-motion replay of its last seconds, as a broadcast shows a crash.
  const segments: Array<{ from: number; to: number; rate: number; label: string | null }> = [{ from: t0, to: t1, rate: 1, label: null }];
  if (t1 - t0 < MIN_S) {
    const from = Math.max(t0, t1 - 4);
    segments.push({ from, to: t1, rate: 0.25, label: 'SLOW MOTION' });
  }
  const total = segments.reduce((a, s) => a + (s.to - s.from) / s.rate, 0);
  const hold = Math.max(0, MIN_S - total);
  const posterT = posterTime(data.events, t0, t1);
  const posterFile = outFile.replace(/\.mp4$/, '.png');
  if (opts.posterOnly) {
    // Just the poster: one frame, the camera settled behind the car.
    const png = await page.clipFrame(sceneAt(replay, posterT), 0, await overlay(posterT));
    await writeFile(posterFile, Buffer.from(png, 'base64'));
    await rm(outFile.replace(/\.mp4$/, '.jpg'), { force: true });
    await page.close();
    log(`${meta.runId}: poster at ${posterT.toFixed(1)} s -> ${posterFile}`);
    return;
  }
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-vf', 'scale=1080:1920:flags=neighbor', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'medium', '-movflags', '+faststart', outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
  const finished = new Promise<void>((resolve, reject) => ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)))));
  let poster: Buffer | null = null;
  let n = 0;
  for (const seg of segments) {
    let first = true;
    for (let t = seg.from; t <= seg.to + 1e-9; t += seg.rate / FPS) {
      const png = await page.clipFrame(sceneAt(replay, t), first ? 0 : seg.rate / FPS, await overlay(t, seg.label));
      first = false;
      const buf = Buffer.from(png, 'base64');
      if (!poster && seg.rate === 1 && t >= posterT - 1e-9) poster = buf;
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
      n++;
      lastPng = buf;
    }
  }
  for (let i = 0; i < Math.round(hold * FPS) && lastPng; i++) {
    if (!ff.stdin.write(lastPng)) await new Promise((r) => ff.stdin.once('drain', r));
    n++;
  }
  ff.stdin.end();
  await finished;
  await page.close();
  // The poster is one clip frame at its native 270 x 480, so the site can show it at a whole-number scale.
  if (poster) await writeFile(posterFile, poster);
  await rm(outFile.replace(/\.mp4$/, '.jpg'), { force: true });
  log(`${meta.runId}: ${n} frames (${(n / FPS).toFixed(1)} s of video) from ${t0.toFixed(1)} s -> ${outFile}`);
}

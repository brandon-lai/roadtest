/** Writing and reading run directories on disk (the runner, tests, publishing). */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type CommandRecord, type EventRecord, type FrameRecord, fromJsonl, type RunBundle, type RunMeta, type StepLine, toJsonl, type TranscriptRecord } from './index';

export interface WriteOptions {
  /** Publish steps as steps.jsonl.gz: a published run log is mostly step lines. */
  gzipSteps?: boolean;
}

export async function writeRun(dir: string, run: RunBundle, opts: WriteOptions = {}): Promise<void> {
  await mkdir(join(dir, 'frames'), { recursive: true });
  const writes: Promise<void>[] = [
    writeFile(join(dir, 'meta.json'), JSON.stringify(run.meta, null, 2) + '\n'),
    writeFile(join(dir, 'commands.json'), JSON.stringify(run.commands) + '\n'),
    writeFile(join(dir, 'events.json'), JSON.stringify(run.events) + '\n'),
    writeFile(join(dir, 'frames.json'), JSON.stringify(run.frames) + '\n'),
    opts.gzipSteps ? writeFile(join(dir, 'steps.jsonl.gz'), gzipSync(toJsonl(run.steps), { level: 9 })) : writeFile(join(dir, 'steps.jsonl'), toJsonl(run.steps)),
    writeFile(join(dir, 'transcript.jsonl'), toJsonl(run.transcript)),
  ];
  for (const f of run.frames) {
    const data = run.frameData?.get(f.id);
    if (data) writes.push(writeFile(join(dir, f.file), Buffer.from(data, 'base64')));
  }
  await Promise.all(writes);
}

export async function readRun(dir: string): Promise<RunBundle> {
  const json = async <T>(name: string) => JSON.parse(await readFile(join(dir, name), 'utf8')) as T;
  const text = (name: string) => readFile(join(dir, name), 'utf8').catch(() => '');
  const steps = async () => {
    const plain = await text('steps.jsonl');
    if (plain) return plain;
    return readFile(join(dir, 'steps.jsonl.gz')).then((b) => gunzipSync(b).toString('utf8'), () => '');
  };
  return {
    meta: await json<RunMeta>('meta.json'),
    commands: await json<CommandRecord[]>('commands.json'),
    events: await json<EventRecord[]>('events.json'),
    frames: await json<FrameRecord[]>('frames.json'),
    steps: fromJsonl<StepLine>(await steps()),
    transcript: fromJsonl<TranscriptRecord>(await text('transcript.jsonl')),
  };
}

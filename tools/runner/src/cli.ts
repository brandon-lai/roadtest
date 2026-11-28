/**
 * The Road Test runner.
 *
 *   pnpm runner calibrate                 reference drivers on every variant; publishes their runs
 *   pnpm runner dry-run                   the whole model path with a mock policy (no key needed)
 *   pnpm runner models                    the model list and which provider keys are set
 *   pnpm runner run --model <id>          one model: 10 license attempts + 10 cone attempts, paused
 *   pnpm runner batch                     every enabled model
 *       --courses license-test,cone-course  --modes paused,realtime  --variants license-01,...
 *       --rerun "<harness bug>"           rerun attempts that already exist (noted on the run)
 *   pnpm runner publish [--import]        rebuild site data and cards (--import copies runs/ model runs in)
 *   pnpm runner clips [--runs a,b]        vertical clips for published runs (needs ffmpeg)
 *       --posters                         only redraw each clip's poster frame
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { type CourseId, resimulate } from '@roadtest/bench-city';
import { createAdapter } from '@roadtest/harness';
import type { Mode } from '@roadtest/runlog';
import { readRun } from '@roadtest/runlog/node';
import { DRY_RUN_MODEL, DRY_RUN_POLICY, runAttempt, runBatch } from './attempt';
import { calibrate } from './calibrate';
import { makeClip } from './clips';
import { findModel, hasKey, KEY_ENV, MODELS } from './models';
import { LOCAL_RUNS, PUBLIC } from './paths';
import { importRuns, publish } from './publish';
import { Renderer } from './renderer';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    courses: { type: 'string', default: 'license-test,cone-course' },
    modes: { type: 'string', default: 'paused' },
    variants: { type: 'string' },
    rerun: { type: 'string' },
    runs: { type: 'string' },
    course: { type: 'string', default: 'cone-course' },
    variant: { type: 'string' },
    mode: { type: 'string', default: 'paused' },
    import: { type: 'boolean', default: false },
    posters: { type: 'boolean', default: false },
  },
});

const list = (s: string | undefined) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

async function main(): Promise<void> {
  const cmd = positionals[0];
  switch (cmd) {
    case 'calibrate': {
      const t = Date.now();
      await calibrate();
      await publish();
      console.log(`calibrated in ${((Date.now() - t) / 1000).toFixed(1)} s`);
      return;
    }
    case 'publish': {
      if (values.import) await importRuns(console.log);
      await publish();
      return;
    }
    case 'models': {
      for (const m of MODELS) console.log(`${m.id.padEnd(18)} ${m.provider.padEnd(11)} ${(m.model || '(not chosen)').padEnd(20)} ${m.enabled ? 'enabled ' : 'slot    '} key ${hasKey(m.provider) ? 'set' : `missing (${KEY_ENV[m.provider].join(' or ')})`}${m.verified ? '' : ', id unverified'}`);
      return;
    }
    case 'dry-run': {
      const course = values.course as CourseId;
      const variant = values.variant ?? (course === 'cone-course' ? 'cone-01' : 'license-01');
      const renderer = await Renderer.start();
      try {
        const page = await renderer.page();
        const out = await runAttempt({ model: DRY_RUN_MODEL, adapter: createAdapter('mock', { policy: DRY_RUN_POLICY }), course, variant, mode: values.mode as Mode, page, overwrite: true });
        const run = await readRun(out.dir);
        const check = await resimulate(run.meta, run.commands);
        console.log(`replay from the log: ${check.verified ? 'every' : 'NOT every'} state hash matched (${run.meta.hashes.length} hashes${check.mismatchAt !== null ? `, diverged at step ${check.mismatchAt}` : ''}); ${run.frames.length} frames written to ${out.dir}/frames`);
        if (!check.verified) process.exitCode = 1;
      } finally {
        await renderer.close();
      }
      return;
    }
    case 'run':
    case 'batch': {
      const models = cmd === 'run' ? [findModel(values.model ?? '')] : MODELS.filter((m) => m.enabled && m.model);
      const missing = [...new Set(models.filter((m) => !hasKey(m.provider)).map((m) => `${m.provider}: ${KEY_ENV[m.provider].join(' or ')}`))];
      if (missing.length) {
        console.error(`Missing provider keys. Set these and run again:\n  ${missing.join('\n  ')}`);
        process.exitCode = 2;
        return;
      }
      for (const m of models) if (!m.verified) console.warn(`warning: ${m.id} model id "${m.model}" is unverified; the provider's reported snapshot is recorded on every run`);
      const renderer = await Renderer.start();
      try {
        const out = await runBatch({ models, courses: list(values.courses) as CourseId[], modes: list(values.modes) as Mode[], variants: list(values.variants), renderer, rerun: values.rerun });
        const done = out.filter((o) => !o.skipped);
        console.log(`${done.length} attempts run, ${out.length - done.length} skipped. Review a sample of replays, then: pnpm runner publish --import`);
      } finally {
        await renderer.close();
      }
      return;
    }
    case 'clips': {
      const runsDir = `${PUBLIC}/runs`;
      const ids = list(values.runs) ?? (await defaultClipRuns(runsDir));
      const renderer = await Renderer.start();
      try {
        for (const id of ids) await makeClip(renderer, `${runsDir}/${id}`, `${PUBLIC}/clips/${id}.mp4`, console.log, { posterOnly: values.posters });
      } finally {
        await renderer.close();
      }
      await publish();
      return;
    }
    default:
      console.log('usage: pnpm runner <calibrate|dry-run|models|run|batch|publish|clips> [options]  (see tools/runner/src/cli.ts)');
      process.exitCode = cmd ? 2 : 0;
  }
}

/** Every published run except the careful driver's routine passes, plus one of those. */
async function defaultClipRuns(runsDir: string): Promise<string[]> {
  if (!existsSync(runsDir)) return [];
  const ids = (await readdir(runsDir)).filter((id) => existsSync(`${runsDir}/${id}/meta.json`));
  return ids.filter((id) => !id.startsWith('cal-careful-') || id === 'cal-careful-license-01').sort();
}

void LOCAL_RUNS;
main().catch((e: unknown) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});

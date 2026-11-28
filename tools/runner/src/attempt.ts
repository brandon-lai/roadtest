/**
 * One model attempt: a session, the harness, frames from the browser, and a
 * run log on disk. Batches are many of these through a per-provider queue.
 */
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { BenchSession, type CourseId, COURSE_VARIANTS, SessionEnvironment } from '@roadtest/bench-city';
import harnessConfig from '@roadtest/config/harness.json';
import { type AgentResult, createAdapter, JsonFileSpendLedger, type MockPolicy, mockResponse, type ProviderAdapter, ProviderQueue, runAgent, type SpendLedger } from '@roadtest/harness';
import type { Mode, RunResult } from '@roadtest/runlog';
import { writeRun } from '@roadtest/runlog/node';
import { type ModelEntry, modelRef } from './models';
import { LOCAL_RUNS } from './paths';
import { BrowserFrameSource, type Renderer, type RendererPage } from './renderer';

export interface AttemptOptions {
  model: ModelEntry;
  adapter: ProviderAdapter;
  course: CourseId;
  variant: string;
  mode: Mode;
  page: RendererPage;
  spend?: SpendLedger;
  out?: string;
  /** Overwrite an existing run, noting why on the run (reruns are only for harness bugs). */
  rerun?: string;
  /** Overwrite without a rerun note: dry runs. */
  overwrite?: boolean;
  log?: (s: string) => void;
}

export interface AttemptOutcome {
  runId: string;
  dir: string;
  result: RunResult;
  agent: AgentResult | null;
  skipped: boolean;
}

export const runIdFor = (modelId: string, variant: string, mode: Mode) => `${modelId}-${variant}-${mode}`;

export async function runAttempt(o: AttemptOptions): Promise<AttemptOutcome> {
  const log = o.log ?? console.log;
  const runId = runIdFor(o.model.id, o.variant, o.mode);
  const dir = `${o.out ?? LOCAL_RUNS}/${runId}`;
  if (existsSync(`${dir}/meta.json`) && !o.rerun && !o.overwrite) {
    log(`skip ${runId}: already run (pass --rerun "<harness bug>" to run it again)`);
    return { runId, dir, result: { status: 'error', reason: 'skipped', metrics: {} }, agent: null, skipped: true };
  }
  const session = await BenchSession.create({
    course: o.course,
    variant: o.variant,
    mode: o.mode,
    runId,
    driver: { kind: 'model', provider: o.model.provider, model: o.model.model, label: o.model.label, snapshot: null, reasoning: o.model.reasoning },
  });
  session.frameSource = new BrowserFrameSource(o.page);
  if (o.rerun) session.note(`Rerun: ${o.rerun}`);
  if (!o.model.verified) session.note(`Model id "${o.model.model}" was not yet verified against the provider's model list; the snapshot below is what the provider reported serving.`);
  const env = new SessionEnvironment(session);
  const started = Date.now();
  const agent = await runAgent({ adapter: o.adapter, model: modelRef(o.model), env, pricing: o.model.pricing, spend: o.spend, onEvent: (e) => env.record(e) });
  env.stopClock();
  if (!session.ended) session.stop('error', `harness stopped: ${agent.stop}`);
  (session.driver as { snapshot: string | null }).snapshot = agent.snapshot;
  if (agent.stop !== 'environment') session.note(`Harness ended the attempt: ${agent.stop}${agent.stopDetail && 'message' in agent.stopDetail ? ` (${agent.stopDetail.message})` : ''}`);
  const bundle = session.bundle({ inputTokens: agent.usage.inputTokens, outputTokens: agent.usage.outputTokens, cachedInputTokens: agent.usage.cachedInputTokens, usd: agent.costUsd });
  const m = bundle.meta.result!.metrics;
  m.thinkS = agent.medianThinkMs === null ? null : Math.round(agent.medianThinkMs / 100) / 10;
  m.refused = bundle.meta.result!.status === 'refused';
  m.requests = agent.turns.filter((t) => t.role === 'assistant').length;
  m.wallS = Math.round((Date.now() - started) / 100) / 10;
  await rm(dir, { recursive: true, force: true });
  await writeRun(dir, bundle);
  const r = bundle.meta.result!;
  log(`${runId}: ${r.status}${r.reason ? ` (${r.reason})` : ''}; ${bundle.frames.length} frames, ${m.requests} requests, ${m.wallS} s wall`);
  session.free();
  return { runId, dir, result: r, agent, skipped: false };
}

export interface BatchOptions {
  models: ModelEntry[];
  courses: CourseId[];
  modes: Mode[];
  variants?: string[];
  renderer: Renderer;
  rerun?: string;
  log?: (s: string) => void;
}

/** Every attempt for every model, queued per provider; real-time attempts run alone on their key. */
export async function runBatch(o: BatchOptions): Promise<AttemptOutcome[]> {
  const queue = new ProviderQueue({ concurrency: harnessConfig.perProviderConcurrency });
  const spend = new JsonFileSpendLedger(`${LOCAL_RUNS}/spend.json`, harnessConfig.spendCapUsd);
  const pages: RendererPage[] = [];
  const takePage = async () => pages.pop() ?? (await o.renderer.page());
  const jobs: Promise<AttemptOutcome>[] = [];
  for (const model of o.models) {
    const adapter = createAdapter(model.provider);
    for (const course of o.courses)
      for (const mode of o.modes)
        for (const variant of COURSE_VARIANTS[course].filter((v) => !o.variants || o.variants.includes(v))) {
          jobs.push(
            queue.run(
              model.provider,
              async () => {
                const page = await takePage();
                try {
                  return await runAttempt({ model, adapter, course, variant, mode, page, spend, rerun: o.rerun, log: o.log });
                } finally {
                  pages.push(page);
                }
              },
              { exclusive: mode === 'realtime' },
            ),
          );
        }
  }
  return Promise.all(jobs);
}

/**
 * The dry run's stand-in for a model: look ahead, then drive straight on for
 * two seconds, every time. It exercises the whole path (prompt, tools, frames
 * from the browser, paused stepping, the run log, the replay) and is never
 * published as a result.
 */
export const DRY_RUN_POLICY: MockPolicy = (req) => {
  const last = req.turns[req.turns.length - 1];
  const lastWasObserve = last?.role === 'tool' && last.results.some((r) => r.call.name === 'observe');
  if (!lastWasObserve) return mockResponse({ toolCalls: [{ name: 'observe', args: { view: 'front' } }], usage: { inputTokens: 900, outputTokens: 30 }, snapshot: 'mock-dry-run' });
  return mockResponse({
    toolCalls: [{ name: 'set_motion', args: { direction: 'forward', steering_pct: 0, target_speed: 6, duration_s: 2, reason: 'Dry run: a scripted stand-in for a model, driving straight ahead.' } }],
    usage: { inputTokens: 1000, outputTokens: 60 },
    snapshot: 'mock-dry-run',
  });
};

export const DRY_RUN_MODEL: ModelEntry = {
  id: 'dry-run',
  provider: 'mock',
  model: 'mock-dry-run',
  label: 'Dry run (mock policy)',
  reasoning: 'none',
  verified: true,
  enabled: false,
  pricing: { inputPerMTok: null, outputPerMTok: null },
};

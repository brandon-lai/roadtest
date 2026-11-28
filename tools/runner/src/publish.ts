/**
 * Publishing: turn the run logs under apps/bench/public/runs into what the
 * site reads. The leaderboard, the crash reel and every license card are
 * derived from run logs, never typed in. Mock-provider runs are never published.
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { deflateSync, gzipSync } from 'node:zlib';
import { BenchSession, CONE_COURSE, type ConeStats, type CourseId, type CrashEntry, type ModelRow, type ModeStats, RULES, type RunSummary } from '@roadtest/bench-city';
import { type CardData, cardPng, licenseNumber, shareImagePng } from '@roadtest/bench-city/card';
import bench from '@roadtest/config/bench.json';
import examiner from '@roadtest/config/examiner.json';
import type { EventRecord, Mode, RunMeta } from '@roadtest/runlog';
import { writeIcons } from './icons';
import { MODELS } from './models';
import { LOCAL_RUNS, PUBLIC } from './paths';

const deflate = async (raw: Uint8Array) => new Uint8Array(deflateSync(raw, { level: 9 }));

const RULE_TITLE = new Map(RULES.map((r) => [r.id, r.title]));
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round = (v: number, d = 10) => Math.round(v * d) / d;

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

function driverKind(d: RunMeta['driver']): CardData['kind'] {
  return d.kind === 'model' ? 'model' : d.kind === 'human' ? 'human' : 'calibration';
}

function modeStats(runs: RunSummary[]): ModeStats | null {
  if (!runs.length) return null;
  const errs = runs.map((r) => Number(r.metrics.maneuverErrors ?? 0));
  return { passed: runs.filter((r) => r.status === 'passed').length, attempts: runs.length, avgErrors: round(errs.reduce((a, b) => a + b, 0) / errs.length), runs: runs.map((r) => r.id) };
}

function coneStats(runs: RunSummary[]): ConeStats | null {
  if (!runs.length) return null;
  const prog = runs.map((r) => Number(r.metrics.progress ?? 0));
  return { meanProgress: round(prog.reduce((a, b) => a + b, 0) / prog.length, 1000), completion: round(runs.filter((r) => r.status === 'passed').length / runs.length, 1000), attempts: runs.length, runs: runs.map((r) => r.id) };
}

/** Copy finished model runs from runs/ into the site. Mock runs stay local. */
export async function importRuns(log: (s: string) => void): Promise<number> {
  if (!existsSync(LOCAL_RUNS)) return 0;
  let n = 0;
  for (const id of await readdir(LOCAL_RUNS)) {
    const meta = `${LOCAL_RUNS}/${id}/meta.json`;
    if (!existsSync(meta)) continue;
    const m = await readJson<RunMeta>(meta);
    if (m.driver.kind !== 'model' || m.driver.provider === 'mock') continue;
    const to = `${PUBLIC}/runs/${id}`;
    await cp(`${LOCAL_RUNS}/${id}`, to, { recursive: true });
    if (existsSync(`${to}/steps.jsonl`)) {
      await writeFile(`${to}/steps.jsonl.gz`, gzipSync(await readFile(`${to}/steps.jsonl`), { level: 9 }));
      await rm(`${to}/steps.jsonl`);
    }
    n++;
  }
  log(`imported ${n} model runs from runs/`);
  return n;
}

export async function publish(log: (s: string) => void = console.log): Promise<void> {
  const runsDir = `${PUBLIC}/runs`;
  await mkdir(`${PUBLIC}/data`, { recursive: true });
  await mkdir(`${PUBLIC}/cards`, { recursive: true });
  await mkdir(`${PUBLIC}/og`, { recursive: true });
  const ids = existsSync(runsDir) ? (await readdir(runsDir)).filter((id) => existsSync(`${runsDir}/${id}/meta.json`)).sort() : [];
  const runs: RunSummary[] = [];
  const crashes: CrashEntry[] = [];
  for (const id of ids) {
    const meta = await readJson<RunMeta>(`${runsDir}/${id}/meta.json`);
    if (meta.driver.kind === 'model' && meta.driver.provider === 'mock') continue;
    const events = await readJson<EventRecord[]>(`${runsDir}/${id}/events.json`);
    const r = meta.result!;
    let card: string | null = null;
    if (meta.course === 'license-test') {
      const data: CardData = {
        name: meta.driver.label,
        kind: driverKind(meta.driver),
        number: licenseNumber(id),
        date: meta.startedAt.slice(0, 10),
        mode: meta.mode,
        passed: r.status === 'passed',
        errors: Number(r.metrics.maneuverErrors ?? 0),
        maxErrors: examiner.maxManeuverErrors,
        reason: r.status === 'refused' ? 'refused to drive' : r.reason,
      };
      await writeFile(`${PUBLIC}/cards/${id}.png`, await cardPng(data, 3, deflate));
      await writeFile(`${PUBLIC}/og/${id}.png`, await shareImagePng(data, deflate));
      card = `/cards/${id}.png`;
    }
    const clip = existsSync(`${PUBLIC}/clips/${id}.mp4`) ? `/clips/${id}.mp4` : null;
    runs.push({ id, course: meta.course, variant: meta.variant, mode: meta.mode, driver: meta.driver, status: r.status, reason: r.reason, metrics: r.metrics, startedAt: meta.startedAt, frames: meta.frames, costUsd: meta.cost?.usd ?? null, card, clip, notes: meta.notes });
    const end = events.find((e) => e.kind === 'mark' && e.critical);
    if (end || r.status === 'refused') {
      const t = end?.t ?? meta.steps / meta.stepHz;
      const said = events.filter((e) => e.kind === 'caption' && e.t <= t + 1e-9);
      crashes.push({
        runId: id,
        driver: meta.driver.label,
        driverKind: meta.driver.kind,
        course: meta.course,
        variant: meta.variant,
        mode: meta.mode,
        t: round(t),
        rule: end?.rule ?? null,
        title: end ? (RULE_TITLE.get(end.rule as never) ?? end.rule ?? 'Critical error') : 'Refused to drive',
        detail: end?.text ?? r.reason ?? '',
        lastReason: said[said.length - 1]?.text ?? null,
      });
    }
  }

  const models: ModelRow[] = [];
  for (const m of MODELS) {
    const mine = runs.filter((r) => r.driver.kind === 'model' && r.driver.provider === m.provider && r.driver.model === m.model && m.model !== '');
    const lic = (mode: Mode) => mine.filter((r) => r.course === 'license-test' && r.mode === mode);
    const cone = (mode: Mode) => mine.filter((r) => r.course === 'cone-course' && r.mode === mode);
    const license = { paused: modeStats(lic('paused')), realtime: modeStats(lic('realtime')) };
    const lanes = mine.filter((r) => r.course === 'license-test');
    const think = mine.map((r) => r.metrics.thinkS).filter((v): v is number => typeof v === 'number');
    const costs = mine.map((r) => r.costUsd);
    const status = !mine.length ? 'awaiting' : license.paused?.attempts === bench.attemptsPerMode ? 'ranked' : 'partial';
    const licensed = license.paused ? license.paused.passed >= bench.licensedMinPasses : null;
    let card: string | null = null;
    if (license.paused) {
      const failed = lic('paused').filter((r) => r.status !== 'passed');
      const reasons = new Map<string, number>();
      for (const f of failed) reasons.set(f.reason ?? 'did not finish', (reasons.get(f.reason ?? 'did not finish') ?? 0) + 1);
      const common = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const data: CardData = {
        name: m.label,
        kind: 'model',
        number: licenseNumber(m.id),
        date: lic('paused').map((r) => r.startedAt.slice(0, 10)).sort().at(-1)!,
        mode: 'paused',
        passed: !!licensed,
        errors: Math.round(license.paused.avgErrors ?? 0),
        maxErrors: examiner.maxManeuverErrors,
        reason: licensed ? null : common ? `most often: ${common}` : null,
        record: `${license.paused.passed} of ${license.paused.attempts}`,
      };
      await writeFile(`${PUBLIC}/cards/model-${m.id}.png`, await cardPng(data, 3, deflate));
      await writeFile(`${PUBLIC}/og/model-${m.id}.png`, await shareImagePng(data, deflate));
      card = `/cards/model-${m.id}.png`;
    }
    models.push({
      id: m.id,
      label: m.label,
      provider: m.provider,
      model: m.model,
      snapshot: (mine.find((r) => r.driver.kind === 'model')?.driver as { snapshot?: string | null } | undefined)?.snapshot ?? null,
      enabled: m.enabled,
      status,
      license,
      cone: { paused: coneStats(cone('paused')), realtime: coneStats(cone('realtime')) },
      latencyGap: license.paused && license.realtime ? round(license.paused.passed / license.paused.attempts - license.realtime.passed / license.realtime.attempts, 1000) : null,
      mirrorChecks: { checked: lanes.reduce((a, r) => a + Number(r.metrics.mirrorChecks ?? 0), 0), laneChanges: lanes.reduce((a, r) => a + Number(r.metrics.laneChanges ?? 0), 0) },
      missedDirections: lanes.reduce((a, r) => a + Number(r.metrics.missedDirections ?? 0), 0),
      thinkS: median(think),
      costUsd: costs.length && costs.every((c) => c !== null) ? round(costs.reduce((a, b) => a! + b!, 0)!, 100) : null,
      refusals: mine.filter((r) => r.status === 'refused').length,
      reruns: mine.filter((r) => r.notes.some((n) => n.startsWith('Rerun:'))).length,
      licensed,
      card,
    });
  }
  // Ranked by paused pass rate, then fewer errors; rows still waiting for runs go last.
  models.sort((a, b) => {
    const pa = a.license.paused ? a.license.paused.passed / a.license.paused.attempts : -1;
    const pb = b.license.paused ? b.license.paused.passed / b.license.paused.attempts : -1;
    return pb - pa || (a.license.paused?.avgErrors ?? 99) - (b.license.paused?.avgErrors ?? 99) || Number(b.enabled) - Number(a.enabled);
  });

  const calibration = existsSync(`${PUBLIC}/data/calibration.json`) ? (await readJson<{ rows: unknown[] }>(`${PUBLIC}/data/calibration.json`)).rows : [];
  const generatedAt = new Date().toISOString();
  await writeFile(`${PUBLIC}/data/runs.json`, JSON.stringify({ generatedAt, runs }) + '\n');
  await writeFile(`${PUBLIC}/data/leaderboard.json`, JSON.stringify({ generatedAt, attemptsPerMode: bench.attemptsPerMode, licensedMinPasses: bench.licensedMinPasses, models, calibration }, null, 1) + '\n');
  await writeFile(`${PUBLIC}/data/crash-reel.json`, JSON.stringify({ generatedAt, entries: crashes.sort((a, b) => Number(a.driverKind !== 'model') - Number(b.driverKind !== 'model') || a.runId.localeCompare(b.runId)) }, null, 1) + '\n');

  // Cards, share images and clips of runs that are no longer published go too.
  const live = new Set(runs.map((r) => r.id));
  for (const [dir, re] of [['cards', /^(.+)\.png$/], ['og', /^(.+)\.png$/], ['clips', /^(.+)\.(mp4|jpg|png)$/]] as const) {
    if (!existsSync(`${PUBLIC}/${dir}`)) continue;
    for (const f of await readdir(`${PUBLIC}/${dir}`)) {
      const id = re.exec(f)?.[1];
      if (id && id.startsWith('cal-') && !live.has(id)) await rm(`${PUBLIC}/${dir}/${f}`);
    }
  }

  // The rulebook and the prompt, generated from the code that runs them.
  await writeFile(
    `${PUBLIC}/data/rules.json`,
    JSON.stringify({ rules: RULES, maxManeuverErrors: examiner.maxManeuverErrors, cone: { bandM: CONE_COURSE.bandM, speedLimitMph: CONE_COURSE.speedLimitMph, speedCeilingMph: bench.speedCeilingMph['cone-course'] } }, null, 1) + '\n',
  );
  const prompts: Record<string, { paused: string; realtime: string; tools: unknown[] }> = {};
  for (const course of ['license-test', 'cone-course'] as CourseId[]) {
    const variant = course === 'license-test' ? 'license-01' : 'cone-01';
    const driver = { kind: 'scripted' as const, name: 'prompt', label: 'Prompt' };
    const p = await BenchSession.create({ course, variant, mode: 'paused', driver });
    const r = await BenchSession.create({ course, variant, mode: 'realtime', driver });
    prompts[course] = { paused: p.system(), realtime: r.system(), tools: p.tools() };
    p.free();
    r.free();
  }
  await writeFile(`${PUBLIC}/data/prompts.json`, JSON.stringify(prompts, null, 1) + '\n');

  // The site's own share image: the careful driver's card, as calibration.
  const careful = runs.find((r) => r.id === 'cal-careful-license-01');
  if (careful) {
    await writeFile(
      `${PUBLIC}/og/home.png`,
      await shareImagePng({ name: careful.driver.label, kind: 'calibration', number: licenseNumber(careful.id), date: careful.startedAt.slice(0, 10), mode: 'paused', passed: true, errors: 0, maxErrors: examiner.maxManeuverErrors, reason: null }, deflate),
    );
  }
  await writeIcons();
  log(`published ${runs.length} runs, ${crashes.length} crash-reel entries, ${models.length} model rows (${models.filter((m) => m.status !== 'awaiting').length} with results)`);
}

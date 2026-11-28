import type { CrashEntry, Leaderboard, RunSummary } from '@roadtest/bench-city';
import { use } from 'react';

const cache = new Map<string, Promise<unknown>>();

/** Fetch a published JSON file once per page load. */
export function load<T>(path: string): Promise<T> {
  let p = cache.get(path) as Promise<T> | undefined;
  if (!p) {
    p = fetch(path).then((r) => {
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.json() as Promise<T>;
    });
    cache.set(path, p);
  }
  return p;
}

export const useLeaderboard = () => use(load<Leaderboard>('/data/leaderboard.json'));
export const useRuns = () => use(load<{ generatedAt: string; runs: RunSummary[] }>('/data/runs.json')).runs;
export const useCrashReel = () => use(load<{ entries: CrashEntry[] }>('/data/crash-reel.json')).entries;
export interface Prompts {
  [course: string]: { paused: string; realtime: string; tools: unknown[] };
}
export const usePrompts = () => use(load<Prompts>('/data/prompts.json'));

/** A visitor's own run, handed from the drive page to the replay page. */
export const YOURS_KEY = 'roadtest:yours';

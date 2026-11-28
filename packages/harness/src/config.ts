import harnessConfig from '@roadtest/config/harness.json';
import type { ProviderId } from './types';
import { isRecord } from './util';

export const PROVIDER_IDS: readonly ProviderId[] = ['anthropic', 'openai', 'google', 'xai', 'openrouter', 'mock'];

/** Per-attempt limits for runAgent. Defaults come from config/harness.json. */
export interface AgentLimits {
  requestTimeoutMs: number;
  maxRetries: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  retryAfterMaxMs: number;
  keepImages: number;
  imagePruneStep: number;
  maxTurns: number;
  maxTokensPerRun: number;
  maxOutputTokensPerTurn: number;
  nudgesBeforeRefusal: number;
  nudgeText: string;
}

export interface HarnessConfig extends AgentLimits {
  perProviderConcurrency: Record<ProviderId, number>;
  spendCapUsd: Record<ProviderId, number | null>;
}

type IntKey = Exclude<keyof AgentLimits, 'nudgeText'>;

const MINIMUMS: Record<IntKey, number> = {
  requestTimeoutMs: 1,
  maxRetries: 0,
  backoffBaseMs: 0,
  backoffMaxMs: 0,
  retryAfterMaxMs: 0,
  keepImages: 0,
  imagePruneStep: 1,
  maxTurns: 1,
  maxTokensPerRun: 1,
  maxOutputTokensPerTurn: 1,
  nudgesBeforeRefusal: 0,
};

/** Validates a parsed harness.json; throws naming the offending key. */
export function parseHarnessConfig(raw: unknown, source = 'config/harness.json'): HarnessConfig {
  if (!isRecord(raw)) throw new Error(`${source}: expected a JSON object`);
  const fail = (key: string, why: string): never => {
    throw new Error(`${source}: "${key}" ${why}`);
  };
  const int = (key: IntKey): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isInteger(value)) return fail(key, 'must be an integer');
    if (value < MINIMUMS[key]) return fail(key, `must be at least ${MINIMUMS[key]}`);
    return value;
  };
  const limits = Object.fromEntries((Object.keys(MINIMUMS) as IntKey[]).map((k) => [k, int(k)])) as Record<IntKey, number>;
  if (limits.backoffMaxMs < limits.backoffBaseMs) fail('backoffMaxMs', 'must be at least backoffBaseMs');
  const nudgeText = raw.nudgeText;
  if (typeof nudgeText !== 'string' || nudgeText.trim() === '') fail('nudgeText', 'must be a non-empty string');

  const perProvider = <T>(key: string, check: (v: unknown) => v is T, why: string): Record<ProviderId, T> => {
    const table = raw[key];
    if (!isRecord(table)) return fail(key, 'must be an object keyed by provider id');
    const out = {} as Record<ProviderId, T>;
    for (const provider of PROVIDER_IDS) {
      const value = table[provider];
      if (!check(value)) return fail(`${key}.${provider}`, why);
      out[provider] = value;
    }
    return out;
  };
  const perProviderConcurrency = perProvider(
    'perProviderConcurrency',
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1,
    'must be an integer of at least 1',
  );
  const spendCapUsd = perProvider(
    'spendCapUsd',
    (v): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0),
    'must be a non-negative number or null',
  );
  return { ...limits, nudgeText: nudgeText as string, perProviderConcurrency, spendCapUsd };
}

export const HARNESS_CONFIG: HarnessConfig = parseHarnessConfig(harnessConfig);

/** A fresh, validated copy of config/harness.json. */
export function loadHarnessConfig(): HarnessConfig {
  return parseHarnessConfig(harnessConfig);
}

export function defaultLimits(config: HarnessConfig = HARNESS_CONFIG): AgentLimits {
  const { perProviderConcurrency: _concurrency, spendCapUsd: _caps, ...limits } = config;
  return limits;
}

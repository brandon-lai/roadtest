import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import harnessJson from '@roadtest/config/harness.json';
import {
  costUsd,
  defaultLimits,
  HARNESS_CONFIG,
  JsonFileSpendLedger,
  keptImageCount,
  loadHarnessConfig,
  parseHarnessConfig,
  pruneImages,
  type Turn,
} from '../src';
import { frame, text } from './helpers/fake-env';

// Scratch files live next to the tests, never in the system temp directory.
const scratch = join(fileURLToPath(new URL('.', import.meta.url)), `.scratch-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('JsonFileSpendLedger', () => {
  it('persists spend across instances and reads caps from its options', () => {
    mkdirSync(scratch, { recursive: true });
    const path = join(scratch, 'spend.json');
    const first = new JsonFileSpendLedger(path, { openai: 25, mock: null });
    expect(first.spent('openai')).toBe(0);
    first.add('openai', 1.25);
    first.add('openai', 0.5);
    first.add('anthropic', 2);
    first.add('openai', -3);

    const second = new JsonFileSpendLedger(path, { openai: 25 });
    expect(second.spent('openai')).toBeCloseTo(1.75, 10);
    expect(second.spent('anthropic')).toBe(2);
    expect(second.cap('openai')).toBe(25);
    expect(second.cap('mock')).toBeNull();
    expect(JSON.parse(readFileSync(path, 'utf8')).spentUsd).toEqual({ openai: 1.75, anthropic: 2 });
  });
});

describe('costUsd', () => {
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000, reasoningTokens: 50_000 };

  it('bills the cached share at the cached rate', () => {
    expect(costUsd(usage, { inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: 0.3 })).toBeCloseTo(0.6 * 3 + 0.4 * 0.3 + 0.1 * 15, 10);
    expect(costUsd(usage, { inputPerMTok: 3, outputPerMTok: 15 })).toBeCloseTo(3 + 1.5, 10);
  });

  it('is null when a price that matters is unpublished', () => {
    expect(costUsd(usage, { inputPerMTok: 3, outputPerMTok: null })).toBeNull();
    expect(costUsd(usage, { inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: null })).toBeNull();
    expect(costUsd({ ...usage, cachedInputTokens: 0 }, { inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: null })).toBeCloseTo(4.5, 10);
    expect(costUsd(usage, undefined)).toBeNull();
  });
});

describe('harness config', () => {
  it('loads config/harness.json into typed limits', () => {
    expect(loadHarnessConfig()).toEqual(HARNESS_CONFIG);
    const limits = defaultLimits();
    expect(limits).not.toHaveProperty('perProviderConcurrency');
    expect(limits).not.toHaveProperty('spendCapUsd');
  });

  it('rejects bad values, naming the key', () => {
    expect(() => parseHarnessConfig({ ...harnessJson, keepImages: -1 })).toThrow('"keepImages" must be at least 0');
    expect(() => parseHarnessConfig({ ...harnessJson, maxTurns: 2.5 })).toThrow('"maxTurns" must be an integer');
    expect(() => parseHarnessConfig({ ...harnessJson, nudgeText: ' ' })).toThrow('"nudgeText"');
    const { google: _google, ...caps } = harnessJson.spendCapUsd;
    expect(() => parseHarnessConfig({ ...harnessJson, spendCapUsd: caps })).toThrow('"spendCapUsd.google"');
  });
});

describe('stepped image pruning', () => {
  it('lets the window grow to keep + step - 1, then cuts it back to keep', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => keptImageCount(n, 2, 3))).toEqual([1, 2, 3, 4, 2, 3, 4, 2]);
    expect([1, 2, 3, 4, 5].map((n) => keptImageCount(n, 2, 1))).toEqual([1, 2, 2, 2, 2]);
  });

  it('leaves earlier history identical between cuts', () => {
    const turns = (n: number): Turn[] => [
      { role: 'user', parts: [text('Begin.')] },
      ...Array.from({ length: n }, (_, i): Turn => ({ role: 'user', parts: [frame(`f${i + 1}`)] })),
    ];
    const fourth = pruneImages(turns(4), 2, 3);
    const fifth = pruneImages(turns(5), 2, 3);
    expect(fourth.droppedImages).toBe(0);
    expect(fifth.droppedImages).toBe(3);
    const sixth = pruneImages(turns(6), 2, 3);
    expect(sixth.turns.slice(0, 6)).toEqual(fifth.turns.slice(0, 6));
  });
});

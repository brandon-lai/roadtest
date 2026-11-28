import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ProviderId } from './types';
import { isRecord } from './util';

/** Cumulative USD spent per provider, checked by the harness before every request. */
export interface SpendLedger {
  spent(provider: ProviderId): number;
  /** Null means no cap. */
  cap(provider: ProviderId): number | null;
  add(provider: ProviderId, usd: number): void;
}

export type SpendCaps = Partial<Record<ProviderId, number | null>>;

export class MemorySpendLedger implements SpendLedger {
  private readonly totals = new Map<ProviderId, number>();

  constructor(
    private readonly caps: SpendCaps = {},
    initial: Partial<Record<ProviderId, number>> = {},
  ) {
    for (const [provider, usd] of Object.entries(initial) as [ProviderId, number][]) this.totals.set(provider, usd);
  }

  spent(provider: ProviderId): number {
    return this.totals.get(provider) ?? 0;
  }

  cap(provider: ProviderId): number | null {
    return this.caps[provider] ?? null;
  }

  add(provider: ProviderId, usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) return;
    this.totals.set(provider, this.spent(provider) + usd);
  }
}

interface LedgerFile {
  spentUsd: Partial<Record<ProviderId, number>>;
  updatedAt?: string;
}

/**
 * Totals persisted as JSON, so caps hold across runner restarts. Every call
 * re-reads the file and writes go through a rename, so several ledgers in one
 * process (or sequential processes) see each other's spend. Concurrent writers
 * in different processes can still race; give each process its own file then.
 */
export class JsonFileSpendLedger implements SpendLedger {
  constructor(
    readonly path: string,
    private readonly caps: SpendCaps = {},
  ) {}

  private read(): LedgerFile {
    if (!existsSync(this.path)) return { spentUsd: {} };
    const json: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
    if (!isRecord(json) || !isRecord(json.spentUsd)) throw new Error(`${this.path} is not a spend ledger ({"spentUsd": {...}})`);
    const spentUsd: Partial<Record<ProviderId, number>> = {};
    for (const [provider, usd] of Object.entries(json.spentUsd)) {
      if (typeof usd === 'number' && Number.isFinite(usd)) spentUsd[provider as ProviderId] = usd;
    }
    return { spentUsd };
  }

  spent(provider: ProviderId): number {
    return this.read().spentUsd[provider] ?? 0;
  }

  cap(provider: ProviderId): number | null {
    return this.caps[provider] ?? null;
  }

  add(provider: ProviderId, usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) return;
    const file = this.read();
    file.spentUsd[provider] = (file.spentUsd[provider] ?? 0) + usd;
    file.updatedAt = new Date().toISOString();
    mkdirSync(dirname(this.path), { recursive: true });
    const scratch = `${this.path}.${process.pid}.tmp`;
    writeFileSync(scratch, `${JSON.stringify(file, null, 2)}\n`);
    renameSync(scratch, this.path);
  }
}

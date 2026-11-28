/**
 * The shape of what the runner publishes for the site (apps/bench/public/data).
 * Everything here is derived from run logs by tools/runner; nothing is typed in.
 */
import type { Mode, RunMeta } from '@roadtest/runlog';
import type { Fault } from './drivers/reference';
import type { CourseId } from './session';

export interface RunSummary {
  id: string;
  course: string;
  variant: string;
  mode: Mode;
  driver: RunMeta['driver'];
  status: string;
  reason: string | null;
  metrics: Record<string, unknown>;
  startedAt: string;
  frames: number;
  costUsd: number | null;
  card: string | null;
  clip: string | null;
  notes: string[];
}

export interface CrashEntry {
  runId: string;
  driver: string;
  driverKind: string;
  course: string;
  variant: string;
  mode: Mode;
  t: number;
  rule: string | null;
  title: string;
  detail: string;
  lastReason: string | null;
}

export interface ModeStats {
  passed: number;
  attempts: number;
  avgErrors: number | null;
  runs: string[];
}

export interface ConeStats {
  meanProgress: number;
  completion: number;
  attempts: number;
  runs: string[];
}

export interface ModelRow {
  id: string;
  label: string;
  provider: string;
  model: string;
  snapshot: string | null;
  enabled: boolean;
  status: 'awaiting' | 'partial' | 'ranked';
  license: Record<Mode, ModeStats | null>;
  cone: Record<Mode, ConeStats | null>;
  latencyGap: number | null;
  mirrorChecks: { checked: number; laneChanges: number };
  missedDirections: number;
  thinkS: number | null;
  costUsd: number | null;
  refusals: number;
  reruns: number;
  licensed: boolean | null;
  card: string | null;
}

export interface CalibrationResult {
  variant: string;
  status: string;
  critical: string | null;
  reason: string | null;
  maneuverErrors: number;
  timeS: number | null;
  runId: string | null;
}

export interface CalibrationRow {
  fault: Fault;
  label: string;
  summary: string;
  course: CourseId;
  intended: string | null;
  results: CalibrationResult[];
  /** Variants where the driver got exactly the outcome it was built for. */
  asIntended: number;
}

export interface Leaderboard {
  generatedAt: string;
  attemptsPerMode: number;
  licensedMinPasses: number;
  models: ModelRow[];
  calibration: CalibrationRow[];
}

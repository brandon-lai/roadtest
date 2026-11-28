import type { Part, Turn } from './types';

/** Stands in for an image the pruner removed; adapters may recognise it via isOmittedFrame. */
export const OMITTED_FRAME_TEXT = '[earlier frame omitted]';

const OMITTED: Part = { type: 'text', text: OMITTED_FRAME_TEXT };

export function isOmittedFrame(part: Part): boolean {
  return part.type === 'text' && part.text === OMITTED_FRAME_TEXT;
}

export interface PrunedConversation {
  turns: Turn[];
  /** Image parts still present. */
  images: number;
  /** Image parts replaced by the placeholder. */
  droppedImages: number;
}

/**
 * How many of `total` images survive. With step 1 that is exactly the newest
 * `keep`. With a larger step the window grows from `keep` to `keep + step - 1`
 * and is then cut back in one go, so the earlier history stays byte-identical
 * between cuts (which keeps provider caches and reasoning valid).
 */
export function keptImageCount(total: number, keep: number, step = 1): number {
  const k = Math.max(0, Math.floor(keep));
  if (total <= k) return total;
  const s = Math.max(1, Math.floor(step));
  return k + ((total - k) % s);
}

function countImages(parts: Part[]): number {
  let n = 0;
  for (const p of parts) if (p.type === 'image') n++;
  return n;
}

/** A copy of `turns` with all but the newest images replaced by a placeholder. The input is not modified. */
export function pruneImages(turns: Turn[], keep: number, step = 1): PrunedConversation {
  let total = 0;
  for (const turn of turns) {
    if (turn.role === 'user') total += countImages(turn.parts);
    else if (turn.role === 'tool') for (const r of turn.results) total += countImages(r.outcome.parts);
  }
  const images = keptImageCount(total, keep, step);
  let toDrop = total - images;
  if (toDrop === 0) return { turns: [...turns], images, droppedImages: 0 };

  const prune = (parts: Part[]): Part[] => {
    if (toDrop === 0 || !parts.some((p) => p.type === 'image')) return parts;
    return parts.map((p) => {
      if (p.type !== 'image' || toDrop === 0) return p;
      toDrop--;
      return OMITTED;
    });
  };

  const out = turns.map((turn): Turn => {
    if (toDrop === 0) return turn;
    if (turn.role === 'user') {
      const parts = prune(turn.parts);
      return parts === turn.parts ? turn : { role: 'user', parts };
    }
    if (turn.role === 'tool') {
      let changed = false;
      const results = turn.results.map((r) => {
        const parts = prune(r.outcome.parts);
        if (parts === r.outcome.parts) return r;
        changed = true;
        return { call: r.call, outcome: { ...r.outcome, parts } };
      });
      return changed ? { role: 'tool', results } : turn;
    }
    return turn;
  });
  return { turns: out, images, droppedImages: total - images };
}

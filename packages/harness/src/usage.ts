import type { Pricing, Usage } from './types';

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 };
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  };
}

/**
 * USD for one usage record. Adapters report `inputTokens` as the whole prompt
 * (cached part included) and `outputTokens` with reasoning included, so the
 * cached share is billed at the cached rate and the rest at the input rate.
 * Cache writes (Anthropic, GPT-5.6+) are billed here at the plain input rate,
 * a slight underestimate. Null when a price that matters is unknown.
 */
export function costUsd(usage: Usage, pricing: Pricing | undefined): number | null {
  if (!pricing || pricing.inputPerMTok === null || pricing.outputPerMTok === null) return null;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  let cachedRate = pricing.inputPerMTok;
  if (cached > 0 && pricing.cachedInputPerMTok !== undefined) {
    if (pricing.cachedInputPerMTok === null) return null;
    cachedRate = pricing.cachedInputPerMTok;
  }
  return (
    ((usage.inputTokens - cached) * pricing.inputPerMTok + cached * cachedRate + usage.outputTokens * pricing.outputPerMTok) /
    1_000_000
  );
}

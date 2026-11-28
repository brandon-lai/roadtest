import modelsConfig from '@roadtest/config/models.json';
import type { ModelRef, Pricing, ProviderId } from '@roadtest/harness';

export interface ModelEntry {
  id: string;
  provider: ProviderId;
  model: string;
  label: string;
  reasoning: string;
  verified: boolean;
  enabled: boolean;
  pricing: Pricing;
}

export const MODELS: ModelEntry[] = modelsConfig.models as ModelEntry[];

export function findModel(id: string): ModelEntry {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`No model "${id}" in config/models.json (have: ${MODELS.map((x) => x.id).join(', ')})`);
  if (!m.model) throw new Error(`config/models.json "${id}" has no model id yet: set the provider's dated snapshot id first`);
  return m;
}

export function modelRef(m: ModelEntry): ModelRef {
  return { provider: m.provider, model: m.model, label: m.label, reasoning: m.reasoning };
}

export function hasPricing(p: Pricing): boolean {
  return p.inputPerMTok !== null && p.outputPerMTok !== null;
}

/** Environment variables each provider's adapter reads its key from. */
export const KEY_ENV: Record<ProviderId, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  xai: ['XAI_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  mock: [],
};

export function hasKey(p: ProviderId): boolean {
  return p === 'mock' || KEY_ENV[p].some((k) => (process.env[k] ?? '').trim() !== '');
}

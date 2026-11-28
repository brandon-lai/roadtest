import type { Part, ProviderId } from '../types';
import { isRecord } from '../util';

export type ImagePart = Extract<Part, { type: 'image' }>;

export function textOf(parts: Part[], separator = '\n'): string {
  return parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join(separator);
}

export function imagesOf(parts: Part[]): ImagePart[] {
  return parts.filter((p): p is ImagePart => p.type === 'image');
}

export function dataUrl(image: ImagePart): string {
  return `data:${image.mediaType};base64,${image.base64}`;
}

/** Tool arguments as an object; anything unparseable is passed on as `{ _raw }` for the environment to reject. */
export function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Invalid JSON from the model: keep the text so the environment can report it.
    }
    return { _raw: raw };
  }
  if (raw === undefined || raw === null) return {};
  return { _raw: JSON.stringify(raw) };
}

export function readEnv(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value.trim() !== '') return value.trim();
  }
  return undefined;
}

export function requireApiKey(provider: ProviderId, key: string | undefined, envNames: string[]): string {
  if (key) return key;
  throw new Error(`${provider}: no API key; pass apiKey or set ${envNames.join(' or ')}`);
}

/** Adapter-private conversation state carries the adapter's name so another adapter's state is never misread. */
export interface Tagged {
  adapter: string;
}

export function readState<T extends Tagged>(state: unknown, adapter: string): T | undefined {
  return isRecord(state) && state.adapter === adapter ? (state as unknown as T) : undefined;
}

export function withErrorPrefix(isError: boolean | undefined, text: string): string {
  return isError ? `Error: ${text}` : text;
}

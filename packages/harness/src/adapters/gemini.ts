import { ProviderResponseError } from '../errors';
import { postJson, versionedUrl } from '../http';
import type { CompletionRequest, CompletionResponse, JsonSchema, Part, ProviderAdapter, ToolCall, ToolOutcome, Turn } from '../types';
import { isRecord } from '../util';
import { imagesOf, parseToolArgs, readEnv, readState, requireApiKey, textOf, type Tagged } from './shared';

const STATE = 'gemini-generate-content';

/** Documented placeholder for function calls the API did not produce (thought-signatures FAQ). */
export const GEMINI_SKIP_SIGNATURE = 'skip_thought_signature_validator';

type GPart = Record<string, unknown>;

interface Content {
  role: 'user' | 'model';
  parts: GPart[];
}

interface GeminiState extends Tagged {
  /** candidates[0].content.parts, replayed unchanged (they carry thoughtSignature). */
  parts: GPart[];
  /** Call ids the adapter made up because the API sent none; they are not echoed back as functionResponse.id. */
  syntheticIds: string[];
}

export interface GeminiAdapterOptions {
  apiKey?: string;
  /** Default GEMINI_BASE_URL or https://generativelanguage.googleapis.com. */
  baseUrl?: string;
  /** Path version. Default v1beta. */
  apiVersion?: string;
  headers?: Record<string, string>;
  /**
   * Put tool-result images inside functionResponse.parts (Gemini 3 and later) rather than as inlineData parts
   * after the function responses. Default: inside, except for gemini-1.x / gemini-2.x model ids.
   */
  framesInFunctionResponse?: boolean;
}

/**
 * Gemini generateContent (POST {base}/v1beta/models/{model}:generateContent). Google now calls generateContent
 * a legacy API (still supported) and recommends the Interactions API. Docs checked 2026-11-27:
 * - https://aistudio.google.com/docs/function-calling.md?generate-content=true
 *   (always echo functionCall.id; multimodal function responses on Gemini 3+ nest inlineData in
 *   functionResponse.parts; parallel responses all follow all the calls)
 * - https://aistudio.google.com/docs/thought-signatures.md?generate-content=true
 *   (return every part with its thoughtSignature unchanged and never merge parts; mandatory for the function
 *   calls of the current turn on Gemini 3+; "skip_thought_signature_validator" for calls the API did not make)
 * - https://ai.google.dev/api/generate-content (usageMetadata, modelVersion, thinkingConfig)
 * - https://ai.google.dev/api/caching#Schema (the OpenAPI subset accepted in FunctionDeclaration.parameters)
 */
export class GeminiAdapter implements ProviderAdapter {
  readonly id = 'google' as const;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly headers: Record<string, string>;
  private readonly framesInFunctionResponse: boolean | undefined;

  constructor(options: GeminiAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? readEnv('GEMINI_API_KEY', 'GOOGLE_API_KEY');
    this.baseUrl = options.baseUrl ?? readEnv('GEMINI_BASE_URL') ?? 'https://generativelanguage.googleapis.com';
    this.apiVersion = options.apiVersion ?? 'v1beta';
    this.headers = options.headers ?? {};
    this.framesInFunctionResponse = options.framesInFunctionResponse;
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const apiKey = requireApiKey(this.id, this.apiKey, ['GEMINI_API_KEY', 'GOOGLE_API_KEY']);
    const model = req.model.model.replace(/^models\//, '');
    const nested = this.framesInFunctionResponse ?? !/gemini-[12][.-]/.test(model);
    const body: Record<string, unknown> = { contents: toContents(req.turns, nested) };
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    if (req.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.parameters) })),
        },
      ];
    }
    const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxOutputTokens };
    const reasoning = req.model.reasoning;
    if (reasoning !== 'provider-default') {
      generationConfig.thinkingConfig = /^\d+$/.test(reasoning) ? { thinkingBudget: Number(reasoning) } : { thinkingLevel: reasoning };
    }
    body.generationConfig = generationConfig;
    const json = await postJson(
      this.id,
      versionedUrl(this.baseUrl, this.apiVersion, `/models/${encodeURIComponent(model)}:generateContent`),
      { 'x-goog-api-key': apiKey, ...this.headers },
      body,
      req.signal,
      retryDelayFromBody,
    );
    return parse(json, req);
  }
}

/** google.rpc.RetryInfo in a 429 body, e.g. {"retryDelay": "13s"}. */
export function retryDelayFromBody(body: string): number | null {
  try {
    const json: unknown = JSON.parse(body);
    const details = isRecord(json) && isRecord(json.error) && Array.isArray(json.error.details) ? json.error.details : [];
    for (const d of details) {
      if (isRecord(d) && typeof d.retryDelay === 'string') {
        const m = /^(\d+(?:\.\d+)?)s$/.exec(d.retryDelay.trim());
        if (m) return Number(m[1]) * 1000;
      }
    }
  } catch {
    // Not JSON: no hint.
  }
  return null;
}

/** Maps a JSON Schema onto the OpenAPI subset of Gemini's Schema type; unsupported keywords are dropped. */
export function toGeminiSchema(schema: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let type = schema.type;
  if (Array.isArray(type)) {
    const concrete = type.filter((t) => t !== 'null');
    if (concrete.length < type.length) out.nullable = true;
    type = concrete[0];
  }
  const numericEnum = schema.enum?.some((v) => typeof v !== 'string') ?? false;
  if (!type) {
    if (schema.properties) type = 'object';
    else if (schema.items) type = 'array';
    else if (schema.enum && numericEnum) type = schema.enum.every((v) => Number.isInteger(v)) ? 'integer' : 'number';
    else type = 'string';
  }
  out.type = type;
  let description = schema.description;
  if (schema.enum) {
    if (numericEnum) {
      // Schema.enum is string-only; keep numeric choices as guidance.
      const choices = `Allowed values: ${schema.enum.join(', ')}.`;
      description = description ? `${description} ${choices}` : choices;
    } else out.enum = schema.enum;
  }
  if (description !== undefined) out.description = description;
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
    const required = (schema.required ?? []).filter((k) => k in schema.properties!);
    if (required.length > 0) out.required = required;
  }
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.minimum !== undefined) out.minimum = schema.minimum;
  if (schema.maximum !== undefined) out.maximum = schema.maximum;
  return out;
}

function userParts(parts: Part[]): GPart[] {
  return parts.flatMap((p): GPart[] => {
    if (p.type === 'text') return p.text ? [{ text: p.text }] : [];
    return [{ inlineData: { mimeType: p.mediaType, data: p.base64 } }];
  });
}

function synthesize(turn: Extract<Turn, { role: 'assistant' }>): GPart[] {
  const parts: GPart[] = [];
  if (turn.text) parts.push({ text: turn.text });
  turn.toolCalls.forEach((call, i) => {
    const part: GPart = { functionCall: { name: call.name, args: call.args, id: call.id } };
    if (i === 0) part.thoughtSignature = GEMINI_SKIP_SIGNATURE;
    parts.push(part);
  });
  return parts;
}

function functionResponses(results: Array<{ call: ToolCall; outcome: ToolOutcome }>, synthetic: Set<string>, nested: boolean): GPart[] {
  const responses: GPart[] = [];
  const trailing: GPart[] = [];
  for (const { call, outcome } of results) {
    const text = textOf(outcome.parts);
    const response: GPart = { name: call.name, response: outcome.isError ? { error: text } : { output: text } };
    if (!synthetic.has(call.id)) response.id = call.id;
    const images = imagesOf(outcome.parts);
    if (images.length > 0 && nested) {
      response.parts = images.map((image, i) => ({
        inlineData: { mimeType: image.mediaType, data: image.base64, displayName: image.frameId ?? `${call.id}-${i + 1}.png` },
      }));
    } else if (images.length > 0) {
      trailing.push({ text: `Frame from ${call.name} (call ${call.id}):` });
      for (const image of images) trailing.push({ inlineData: { mimeType: image.mediaType, data: image.base64 } });
    }
    responses.push({ functionResponse: response });
  }
  return [...responses, ...trailing];
}

function toContents(turns: Turn[], nested: boolean): Content[] {
  const contents: Content[] = [];
  const synthetic = new Set<string>();
  const pushUser = (parts: GPart[]) => {
    if (parts.length === 0) return;
    const last = contents[contents.length - 1];
    if (last?.role === 'user') last.parts.push(...parts);
    else contents.push({ role: 'user', parts });
  };
  for (const turn of turns) {
    if (turn.role === 'user') pushUser(userParts(turn.parts));
    else if (turn.role === 'tool') pushUser(functionResponses(turn.results, synthetic, nested));
    else {
      const state = readState<GeminiState>(turn.providerState, STATE);
      for (const id of state?.syntheticIds ?? []) synthetic.add(id);
      const parts = state ? structuredClone(state.parts) : synthesize(turn);
      // Blocked or empty candidates have no parts to replay; the next user content then merges with the previous one.
      if (parts.length > 0) contents.push({ role: 'model', parts });
    }
  }
  return contents;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parse(json: unknown, req: CompletionRequest): CompletionResponse {
  if (!isRecord(json)) throw new ProviderResponseError('google', 'generateContent reply is not an object');
  const candidate = Array.isArray(json.candidates) && isRecord(json.candidates[0]) ? json.candidates[0] : undefined;
  const content = candidate && isRecord(candidate.content) ? candidate.content : undefined;
  const parts = content && Array.isArray(content.parts) ? content.parts.filter(isRecord) : [];
  const turnNumber = req.turns.filter((t) => t.role === 'assistant').length + 1;
  const syntheticIds: string[] = [];
  const toolCalls: ToolCall[] = [];
  let text = '';
  parts.forEach((part, i) => {
    if (typeof part.text === 'string' && part.thought !== true) text += part.text;
    if (isRecord(part.functionCall)) {
      const fc = part.functionCall;
      let id = typeof fc.id === 'string' && fc.id ? fc.id : '';
      if (!id) {
        id = `gemini_${turnNumber}_${i}`;
        syntheticIds.push(id);
      }
      toolCalls.push({ id, name: String(fc.name), args: parseToolArgs(fc.args) });
    }
  });
  const feedback = isRecord(json.promptFeedback) ? json.promptFeedback : {};
  const stopReason =
    typeof candidate?.finishReason === 'string'
      ? candidate.finishReason
      : typeof feedback.blockReason === 'string'
        ? `blocked:${feedback.blockReason}`
        : 'unknown';
  const meta = isRecord(json.usageMetadata) ? json.usageMetadata : {};
  const thoughts = num(meta.thoughtsTokenCount);
  const state: GeminiState = { adapter: STATE, parts, syntheticIds };
  return {
    text,
    toolCalls,
    usage: {
      // promptTokenCount already includes cached tokens; thoughts are billed as output.
      inputTokens: num(meta.promptTokenCount) + num(meta.toolUsePromptTokenCount),
      outputTokens: num(meta.candidatesTokenCount) + thoughts,
      cachedInputTokens: num(meta.cachedContentTokenCount),
      reasoningTokens: thoughts,
    },
    snapshot: typeof json.modelVersion === 'string' && json.modelVersion ? json.modelVersion : req.model.model,
    stopReason,
    providerState: state,
  };
}

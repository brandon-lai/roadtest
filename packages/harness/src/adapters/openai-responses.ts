import { ProviderHttpError, ProviderResponseError } from '../errors';
import { postJson, versionedUrl } from '../http';
import { isOmittedFrame } from '../prune';
import type { CompletionRequest, CompletionResponse, Part, ProviderAdapter, ToolCall, ToolOutcome, Turn } from '../types';
import { isRecord } from '../util';
import { dataUrl, parseToolArgs, readEnv, readState, requireApiKey, withErrorPrefix, type ImagePart, type Tagged } from './shared';

const STATE = 'openai-responses';

type Item = Record<string, unknown>;

interface ResponsesState extends Tagged {
  provider: 'openai' | 'xai';
  /** The response `output` array, replayed unchanged. */
  output: Item[];
}

export interface OpenAIResponsesAdapterOptions {
  provider?: 'openai' | 'xai';
  apiKey?: string;
  /** Default OPENAI_BASE_URL / XAI_BASE_URL, else https://api.openai.com / https://api.x.ai (with or without /v1). */
  baseUrl?: string;
  headers?: Record<string, string>;
  /** The system prompt as a first input message with this role, or as top-level `instructions`. Default developer (OpenAI), system (xAI). */
  systemPlacement?: 'developer' | 'system' | 'instructions';
  /**
   * 'message' (default): frames go in their own user message items after the function_call_output items, one per
   * frame, so pruning deletes whole items and leaves earlier items untouched. 'output': frames go inside
   * function_call_output.output, and a pruned frame edits that item.
   */
  frames?: 'message' | 'output';
  imageDetail?: 'auto' | 'low' | 'high' | 'original';
  /** Function tool `strict`. Default false: omitting it lets Responses silently switch to strict mode when it can. */
  strictTools?: boolean;
}

const PROFILES = {
  openai: { keyEnv: ['OPENAI_API_KEY'], baseEnv: 'OPENAI_BASE_URL', base: 'https://api.openai.com', system: 'developer' },
  xai: { keyEnv: ['XAI_API_KEY'], baseEnv: 'XAI_BASE_URL', base: 'https://api.x.ai', system: 'system' },
} as const;

/**
 * OpenAI Responses API (POST /v1/responses); xAI serves the same API. Docs checked 2026-11-27:
 * - https://developers.openai.com/api/docs/guides/function-calling
 *   (function_call_output.output is a string or an array of input_text/input_image/input_file; strict defaults)
 * - https://developers.openai.com/api/docs/guides/reasoning#preserve-reasoning-across-calls
 *   (store:false; replay every output item in order; encrypted_content is now returned by default when
 *   stateless, and include:["reasoning.encrypted_content"] is legacy but still accepted)
 * - https://developers.openai.com/api/docs/guides/reasoning#reasoning-item-removal-across-requests
 *   (GPT-6.2+: editing earlier input drops the reasoning after it; deleting whole items does not)
 * - https://developers.openai.com/api/docs/guides/latest-model
 *   (GPT-6.2+ appends top-level instructions after the input, billed uncached; reusable instructions belong
 *   in a developer message as the first input item)
 * - https://docs.x.ai/developers/rest-api-reference/inference/responses (xAI accepts the same request shapes)
 */
export class OpenAIResponsesAdapter implements ProviderAdapter {
  readonly id: 'openai' | 'xai';
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly systemPlacement: 'developer' | 'system' | 'instructions';
  private readonly frames: 'message' | 'output';
  private readonly imageDetail: string | undefined;
  private readonly strictTools: boolean;

  constructor(options: OpenAIResponsesAdapterOptions = {}) {
    this.id = options.provider ?? 'openai';
    const profile = PROFILES[this.id];
    this.apiKey = options.apiKey ?? readEnv(...profile.keyEnv);
    this.baseUrl = options.baseUrl ?? readEnv(profile.baseEnv) ?? profile.base;
    this.headers = options.headers ?? {};
    this.systemPlacement = options.systemPlacement ?? profile.system;
    this.frames = options.frames ?? 'message';
    this.imageDetail = options.imageDetail;
    this.strictTools = options.strictTools ?? false;
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const apiKey = requireApiKey(this.id, this.apiKey, [...PROFILES[this.id].keyEnv]);
    const body: Record<string, unknown> = {
      model: req.model.model,
      input: this.toInput(req),
      store: false,
      include: ['reasoning.encrypted_content'],
      max_output_tokens: req.maxOutputTokens,
    };
    if (req.system && this.systemPlacement === 'instructions') body.instructions = req.system;
    if (req.tools.length > 0) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: this.strictTools,
      }));
    }
    if (req.model.reasoning !== 'provider-default') body.reasoning = { effort: req.model.reasoning };
    const json = await postJson(this.id, versionedUrl(this.baseUrl, 'v1', '/responses'), { authorization: `Bearer ${apiKey}`, ...this.headers }, body, req.signal);
    return this.parse(json, req);
  }

  private image(image: ImagePart): Item {
    const item: Item = { type: 'input_image', image_url: dataUrl(image) };
    if (this.imageDetail) item.detail = this.imageDetail;
    return item;
  }

  private toInput(req: CompletionRequest): Item[] {
    const input: Item[] = [];
    if (req.system && this.systemPlacement !== 'instructions') input.push({ role: this.systemPlacement, content: req.system });
    for (const turn of req.turns) {
      if (turn.role === 'user') this.pushUser(input, turn.parts);
      else if (turn.role === 'tool') this.pushToolResults(input, turn.results);
      else {
        const state = readState<ResponsesState>(turn.providerState, STATE);
        if (state && state.provider === this.id) {
          // A reasoning item without encrypted_content would be looked up server-side, which store:false forbids.
          input.push(...structuredClone(state.output).filter((item) => item.type !== 'reasoning' || typeof item.encrypted_content === 'string'));
        } else input.push(...synthesize(turn));
      }
    }
    return input;
  }

  private pushUser(input: Item[], parts: Part[]): void {
    if (this.frames === 'output') {
      const content = parts.flatMap((p) => (p.type === 'image' ? [this.image(p)] : p.text ? [{ type: 'input_text', text: p.text }] : []));
      if (content.length > 0) input.push({ role: 'user', content });
      return;
    }
    const texts = parts.filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text' && p.text !== '' && !isOmittedFrame(p));
    if (texts.length > 0) input.push({ role: 'user', content: texts.map((p) => ({ type: 'input_text', text: p.text })) });
    for (const p of parts) if (p.type === 'image') input.push({ role: 'user', content: [this.image(p)] });
  }

  private pushToolResults(input: Item[], results: Array<{ call: ToolCall; outcome: ToolOutcome }>): void {
    const frames: Item[] = [];
    for (const { call, outcome } of results) {
      const text = withErrorPrefix(
        outcome.isError,
        outcome.parts
          .filter((p) => p.type === 'text' && !isOmittedFrame(p))
          .map((p) => (p as Extract<Part, { type: 'text' }>).text)
          .join('\n'),
      );
      const images = outcome.parts.filter((p): p is ImagePart => p.type === 'image');
      if (this.frames === 'output') {
        const visual = outcome.parts.filter((p) => p.type === 'image' || isOmittedFrame(p));
        const output =
          visual.length === 0
            ? text
            : [
                ...(text ? [{ type: 'input_text', text }] : []),
                ...visual.map((p) => (p.type === 'image' ? this.image(p) : { type: 'input_text', text: p.text })),
              ];
        input.push({ type: 'function_call_output', call_id: call.id, output });
        continue;
      }
      input.push({ type: 'function_call_output', call_id: call.id, output: text });
      images.forEach((image, i) => {
        const label = `Frame from ${call.name} (call ${call.id})${images.length > 1 ? `, ${i + 1} of ${images.length}` : ''}:`;
        frames.push({ role: 'user', content: [{ type: 'input_text', text: label }, this.image(image)] });
      });
    }
    input.push(...frames);
  }

  private parse(json: unknown, req: CompletionRequest): CompletionResponse {
    if (!isRecord(json) || !Array.isArray(json.output)) throw new ProviderResponseError(this.id, 'Responses reply has no output array');
    if (json.status === 'failed') {
      const error = isRecord(json.error) ? json.error : {};
      const message = typeof error.message === 'string' ? error.message : 'response failed';
      throw new ProviderHttpError(this.id, 500, `${this.id} response failed: ${message}`, null, true, JSON.stringify(json.error ?? null));
    }
    const output = json.output.filter(isRecord);
    const texts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const item of output) {
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (!isRecord(c)) continue;
          if (c.type === 'output_text' && typeof c.text === 'string') texts.push(c.text);
          else if (c.type === 'refusal' && typeof c.refusal === 'string') texts.push(c.refusal);
        }
      } else if (item.type === 'function_call') {
        toolCalls.push({ id: String(item.call_id ?? item.id), name: String(item.name), args: parseToolArgs(item.arguments) });
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    const inputDetails = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : {};
    const outputDetails = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : {};
    const incomplete = isRecord(json.incomplete_details) ? json.incomplete_details : {};
    const state: ResponsesState = { adapter: STATE, provider: this.id, output };
    return {
      text: texts.join('\n'),
      toolCalls,
      usage: {
        inputTokens: num(usage.input_tokens),
        outputTokens: num(usage.output_tokens),
        cachedInputTokens: num(inputDetails.cached_tokens),
        reasoningTokens: num(outputDetails.reasoning_tokens),
      },
      snapshot: typeof json.model === 'string' ? json.model : req.model.model,
      stopReason: json.status === 'incomplete' ? `incomplete:${String(incomplete.reason ?? 'unknown')}` : String(json.status ?? 'unknown'),
      providerState: state,
    };
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function synthesize(turn: Extract<Turn, { role: 'assistant' }>): Item[] {
  const items: Item[] = [];
  if (turn.text) items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: turn.text }] });
  for (const call of turn.toolCalls) {
    items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) });
  }
  return items;
}

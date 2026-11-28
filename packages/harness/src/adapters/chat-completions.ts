import { isRetryableStatus, ProviderHttpError, ProviderResponseError } from '../errors';
import { postJson, versionedUrl } from '../http';
import { isOmittedFrame } from '../prune';
import type { CompletionRequest, CompletionResponse, Part, ProviderAdapter, ToolCall, ToolOutcome, Turn } from '../types';
import { isRecord } from '../util';
import { dataUrl, parseToolArgs, readEnv, readState, requireApiKey, withErrorPrefix, type ImagePart, type Tagged } from './shared';

const STATE = 'chat-completions';

type Message = Record<string, unknown>;

interface RawToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface AssistantMessage {
  content: string | null;
  tool_calls?: RawToolCall[];
  /** OpenRouter's normalised reasoning blocks (encrypted / signed for some models); sent back unchanged. */
  reasoning_details?: unknown[];
}

interface ChatState extends Tagged {
  provider: 'xai' | 'openrouter';
  message: AssistantMessage;
}

export interface ChatCompletionsAdapterOptions {
  provider: 'xai' | 'openrouter';
  apiKey?: string;
  /** Default XAI_BASE_URL / OPENROUTER_BASE_URL, else https://api.x.ai/v1 / https://openrouter.ai/api/v1. */
  baseUrl?: string;
  headers?: Record<string, string>;
  /** OpenRouter app attribution: sent as HTTP-Referer. */
  appUrl?: string;
  /** OpenRouter app attribution: sent as X-OpenRouter-Title and the older X-Title. */
  appTitle?: string;
  imageDetail?: 'auto' | 'low' | 'high';
}

const PROFILES = {
  xai: {
    keyEnv: ['XAI_API_KEY'],
    baseEnv: 'XAI_BASE_URL',
    base: 'https://api.x.ai/v1',
    maxTokens: 'max_completion_tokens',
    effort: (effort: string): Record<string, unknown> => ({ reasoning_effort: effort }),
  },
  openrouter: {
    keyEnv: ['OPENROUTER_API_KEY'],
    baseEnv: 'OPENROUTER_BASE_URL',
    base: 'https://openrouter.ai/api/v1',
    maxTokens: 'max_tokens',
    effort: (effort: string): Record<string, unknown> => ({ reasoning: { effort } }),
  },
} as const;

/**
 * OpenAI-compatible Chat Completions (POST {base}/chat/completions) for OpenRouter, and for xAI on request.
 * Docs checked 2026-11-27:
 * - https://openrouter.ai/docs/guides/features/tool-calling (tools nested under `function`; results as role "tool")
 * - https://openrouter.ai/docs/guides/best-practices/reasoning-tokens#preserving-reasoning
 *   (send `reasoning_details` back unchanged on the assistant message; `reasoning: { effort }`)
 * - https://openrouter.ai/docs/app-attribution (HTTP-Referer; X-OpenRouter-Title, X-Title still accepted)
 * - https://docs.x.ai/developers/rest-api-reference/inference/chat-completions (max_completion_tokens replaces the
 *   deprecated max_tokens; reasoning_effort). xAI deprecates this endpoint in favour of Responses, which carries
 *   encrypted reasoning across turns: https://docs.x.ai/developers/model-capabilities/legacy/chat-completions
 */
export class ChatCompletionsAdapter implements ProviderAdapter {
  readonly id: 'xai' | 'openrouter';
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly imageDetail: string | undefined;

  constructor(options: ChatCompletionsAdapterOptions) {
    this.id = options.provider;
    const profile = PROFILES[this.id];
    this.apiKey = options.apiKey ?? readEnv(...profile.keyEnv);
    this.baseUrl = options.baseUrl ?? readEnv(profile.baseEnv) ?? profile.base;
    const attribution: Record<string, string> = {};
    if (options.appUrl) attribution['HTTP-Referer'] = options.appUrl;
    if (options.appTitle) {
      attribution['X-OpenRouter-Title'] = options.appTitle;
      attribution['X-Title'] = options.appTitle;
    }
    this.headers = { ...attribution, ...options.headers };
    this.imageDetail = options.imageDetail;
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const profile = PROFILES[this.id];
    const apiKey = requireApiKey(this.id, this.apiKey, [...profile.keyEnv]);
    const body: Record<string, unknown> = { model: req.model.model, messages: this.toMessages(req) };
    if (req.tools.length > 0) {
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    body[profile.maxTokens] = req.maxOutputTokens;
    if (req.model.reasoning !== 'provider-default') Object.assign(body, profile.effort(req.model.reasoning));
    const json = await postJson(
      this.id,
      versionedUrl(this.baseUrl, 'v1', '/chat/completions'),
      { authorization: `Bearer ${apiKey}`, ...this.headers },
      body,
      req.signal,
    );
    return this.parse(json, req);
  }

  private image(image: ImagePart): Message {
    const imageUrl: Record<string, unknown> = { url: dataUrl(image) };
    if (this.imageDetail) imageUrl.detail = this.imageDetail;
    return { type: 'image_url', image_url: imageUrl };
  }

  private toMessages(req: CompletionRequest): Message[] {
    const messages: Message[] = [];
    if (req.system) messages.push({ role: 'system', content: req.system });
    for (const turn of req.turns) {
      if (turn.role === 'user') {
        const content = this.userContent(turn.parts);
        if (content !== null) messages.push({ role: 'user', content });
      } else if (turn.role === 'tool') {
        this.pushToolResults(messages, turn.results);
      } else {
        const state = readState<ChatState>(turn.providerState, STATE);
        const message = state && state.provider === this.id ? structuredClone(state.message) : synthesize(turn);
        if (!message.content && !message.tool_calls?.length) continue;
        messages.push({ role: 'assistant', ...message });
      }
    }
    return messages;
  }

  private userContent(parts: Part[]): string | Message[] | null {
    if (!parts.some((p) => p.type === 'image')) {
      const text = parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      return text.trim() ? text : null;
    }
    return parts.flatMap((p) => (p.type === 'image' ? [this.image(p)] : p.text ? [{ type: 'text', text: p.text }] : []));
  }

  /** Tool messages carry text only, so any frames follow in one user message, labelled by call. */
  private pushToolResults(messages: Message[], results: Array<{ call: ToolCall; outcome: ToolOutcome }>): void {
    const frames: Message[] = [];
    for (const { call, outcome } of results) {
      const text = outcome.parts
        .filter((p) => p.type === 'text' && !isOmittedFrame(p))
        .map((p) => (p as Extract<Part, { type: 'text' }>).text)
        .join('\n');
      messages.push({ role: 'tool', tool_call_id: call.id, content: withErrorPrefix(outcome.isError, text) || '(no text output)' });
      const visual = outcome.parts.filter((p) => p.type === 'image' || isOmittedFrame(p));
      if (visual.length === 0) continue;
      frames.push({ type: 'text', text: `Frame from ${call.name} (call ${call.id}):` });
      for (const p of visual) frames.push(p.type === 'image' ? this.image(p) : { type: 'text', text: p.text });
    }
    if (frames.length > 0) messages.push({ role: 'user', content: frames });
  }

  private parse(json: unknown, req: CompletionRequest): CompletionResponse {
    if (!isRecord(json)) throw new ProviderResponseError(this.id, 'Chat Completions reply is not an object');
    if (json.error !== undefined && json.error !== null && !Array.isArray(json.choices)) throw this.bodyError(json.error);
    const choice = Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : undefined;
    if (!choice) throw new ProviderResponseError(this.id, 'Chat Completions reply has no choices');
    if (choice.finish_reason === 'error') throw this.bodyError(choice.error);
    const raw = isRecord(choice.message) ? choice.message : {};
    let text = '';
    if (typeof raw.content === 'string') text = raw.content;
    else if (Array.isArray(raw.content)) {
      text = raw.content
        .filter((c): c is Record<string, unknown> => isRecord(c) && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text as string)
        .join('');
    }
    const turnNumber = req.turns.filter((t) => t.role === 'assistant').length + 1;
    const rawCalls: RawToolCall[] = (Array.isArray(raw.tool_calls) ? raw.tool_calls : [])
      .filter((tc): tc is Record<string, unknown> => isRecord(tc) && isRecord(tc.function))
      .map((tc, i) => {
        const fn = tc.function as Record<string, unknown>;
        const args = fn.arguments;
        return {
          id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${turnNumber}_${i}`,
          type: 'function' as const,
          function: { name: String(fn.name), arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
        };
      });
    const message: AssistantMessage = { content: text || null };
    if (rawCalls.length > 0) message.tool_calls = rawCalls;
    if (Array.isArray(raw.reasoning_details) && raw.reasoning_details.length > 0) message.reasoning_details = raw.reasoning_details;
    const usage = isRecord(json.usage) ? json.usage : {};
    const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
    const completionDetails = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
    const state: ChatState = { adapter: STATE, provider: this.id, message };
    return {
      text,
      toolCalls: rawCalls.map((tc) => ({ id: tc.id, name: tc.function.name, args: parseToolArgs(tc.function.arguments) })),
      usage: {
        inputTokens: num(usage.prompt_tokens),
        outputTokens: num(usage.completion_tokens),
        cachedInputTokens: num(promptDetails.cached_tokens),
        reasoningTokens: num(completionDetails.reasoning_tokens),
      },
      snapshot: typeof json.model === 'string' ? json.model : req.model.model,
      stopReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : 'unknown',
      providerState: state,
    };
  }

  /** OpenRouter can report upstream failures inside a 200 body; `code` is an HTTP status when present. */
  private bodyError(error: unknown): ProviderHttpError {
    const e = isRecord(error) ? error : {};
    const status = typeof e.code === 'number' ? e.code : 502;
    const message = typeof e.message === 'string' ? e.message : 'upstream error';
    return new ProviderHttpError(this.id, status, `${this.id} error ${status}: ${message}`, null, isRetryableStatus(status), JSON.stringify(error ?? null));
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function synthesize(turn: Extract<Turn, { role: 'assistant' }>): AssistantMessage {
  const message: AssistantMessage = { content: turn.text || null };
  if (turn.toolCalls.length > 0) {
    message.tool_calls = turn.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  }
  return message;
}

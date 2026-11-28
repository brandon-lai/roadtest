import { ProviderResponseError } from '../errors';
import { postJson, versionedUrl } from '../http';
import type { CompletionRequest, CompletionResponse, Part, ProviderAdapter, ToolCall, ToolOutcome, Turn } from '../types';
import { isRecord, sha256, stableStringify } from '../util';
import { parseToolArgs, readEnv, readState, requireApiKey, type Tagged } from './shared';

/** Current version per https://platform.claude.com/docs/en/api/versioning; our requests are identical under 2023-06-01. */
export const ANTHROPIC_API_VERSION = '2026-10-21';

const STATE = 'anthropic-messages';
const EPHEMERAL = { type: 'ephemeral' } as const;

type Block = { type: string; [key: string]: unknown };

interface Message {
  role: 'user' | 'assistant';
  content: Block[];
}

interface AnthropicState extends Tagged {
  /** The response `content`, replayed unchanged. */
  content: Block[];
  /** Fingerprint of system, tools and every earlier message (thinking excluded) when this reply was produced. */
  prefix: string;
}

interface AssistantSlot {
  index: number;
  prefix: string | undefined;
}

export interface AnthropicAdapterOptions {
  apiKey?: string;
  /** Default ANTHROPIC_BASE_URL or https://api.anthropic.com (with or without /v1). */
  baseUrl?: string;
  /** The anthropic-version header. */
  apiVersion?: string;
  headers?: Record<string, string>;
  /** cache_control breakpoints on the system prompt and the history before the oldest kept image. Default true. */
  promptCaching?: boolean;
  /**
   * Thinking blocks that came after content the harness has since changed (pruned images):
   * 'auto' drops them for models that run the preserved-thinking prefix check, 'drop' always, 'keep' never.
   */
  staleThinking?: 'auto' | 'drop' | 'keep';
}

/**
 * Claude Messages API (POST /v1/messages). Docs checked 2026-11-27:
 * - https://platform.claude.com/docs/en/api/messages/create
 * - https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
 *   (send the reply's `content` back unchanged; tool_result content may mix text and image blocks)
 * - https://platform.claude.com/docs/en/build-with-claude/thinking
 *   (thinking and redacted_thinking blocks go back complete and unmodified)
 * - https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 *   (on Fable/Mythos 5.1+ and Opus/Sonnet/Haiku 5.5+, thinking produced before an earlier message
 *   changed fails a prefix check, a 400 on some models; the oldest blocks may be left out)
 * - https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 *   (cache_control on the last block whose prefix stays identical across requests)
 */
export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly headers: Record<string, string>;
  private readonly caching: boolean;
  private readonly staleThinking: 'auto' | 'drop' | 'keep';

  constructor(options: AnthropicAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? readEnv('ANTHROPIC_API_KEY');
    this.baseUrl = options.baseUrl ?? readEnv('ANTHROPIC_BASE_URL') ?? 'https://api.anthropic.com';
    this.apiVersion = options.apiVersion ?? ANTHROPIC_API_VERSION;
    this.headers = options.headers ?? {};
    this.caching = options.promptCaching ?? true;
    this.staleThinking = options.staleThinking ?? 'auto';
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const apiKey = requireApiKey(this.id, this.apiKey, ['ANTHROPIC_API_KEY']);
    const tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const { messages, assistants } = toMessages(req.turns);
    const prefixes = prefixFingerprints(req.system, tools, messages);
    if (this.staleThinking === 'drop' || (this.staleThinking === 'auto' && runsPrefixCheck(req.model.model))) {
      dropStaleThinking(messages, assistants, prefixes);
    }
    if (this.caching) markStablePrefix(messages);

    const body: Record<string, unknown> = { model: req.model.model, max_tokens: req.maxOutputTokens };
    if (req.system) body.system = this.caching ? [{ type: 'text', text: req.system, cache_control: EPHEMERAL }] : req.system;
    if (tools.length > 0) body.tools = tools;
    body.messages = messages;
    if (req.model.reasoning !== 'provider-default') body.output_config = { effort: req.model.reasoning };

    const json = await postJson(
      this.id,
      versionedUrl(this.baseUrl, 'v1', '/messages'),
      { 'x-api-key': apiKey, 'anthropic-version': this.apiVersion, ...this.headers },
      body,
      req.signal,
    );
    return parseMessage(json, req, prefixes[messages.length]!);
  }
}

/**
 * Whether thinking from this model is subject to the preserved-thinking prefix check: Claude Fable and
 * Mythos 5.1+, Opus/Sonnet/Haiku 5.5+. Ids this cannot parse are assumed to be checked, which is the safe side.
 */
export function runsPrefixCheck(model: string): boolean {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (!m) return true;
  const major = Number(m[2]);
  const minor = Number(m[3] ?? 0);
  const [needMajor, needMinor] = m[1] === 'fable' || m[1] === 'mythos' ? [5, 1] : [5, 5];
  return major > needMajor || (major === needMajor && minor >= needMinor);
}

function isThinking(block: Block): boolean {
  return block.type === 'thinking' || block.type === 'redacted_thinking';
}

function partBlocks(part: Part): Block[] {
  if (part.type === 'text') return part.text.trim() ? [{ type: 'text', text: part.text }] : [];
  return [{ type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.base64 } }];
}

function toolResult(call: ToolCall, outcome: ToolOutcome): Block {
  const block: Block = { type: 'tool_result', tool_use_id: call.id };
  const content = outcome.parts.flatMap(partBlocks);
  if (content.length > 0) block.content = content;
  if (outcome.isError) block.is_error = true;
  return block;
}

function synthesize(turn: Extract<Turn, { role: 'assistant' }>): Block[] {
  const content: Block[] = [];
  if (turn.text.trim()) content.push({ type: 'text', text: turn.text });
  for (const call of turn.toolCalls) content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
  return content;
}

function toMessages(turns: Turn[]): { messages: Message[]; assistants: AssistantSlot[] } {
  const messages: Message[] = [];
  const assistants: AssistantSlot[] = [];
  const pushUser = (content: Block[]) => {
    if (content.length === 0) return;
    const last = messages[messages.length - 1];
    if (last?.role === 'user') last.content.push(...content);
    else messages.push({ role: 'user', content });
  };
  for (const turn of turns) {
    if (turn.role === 'user') pushUser(turn.parts.flatMap(partBlocks));
    else if (turn.role === 'tool') pushUser(turn.results.map((r) => toolResult(r.call, r.outcome)));
    else {
      const state = readState<AnthropicState>(turn.providerState, STATE);
      const content = state ? structuredClone(state.content) : synthesize(turn);
      // A reply with no text or tool use (a refusal, or thinking cut off by max_tokens) cannot be sent back.
      // Leaving it out on every request keeps the remaining thinking an unbroken run.
      if (!content.some((b) => !isThinking(b))) continue;
      assistants.push({ index: messages.length, prefix: state?.prefix });
      messages.push({ role: 'assistant', content });
    }
  }
  return { messages, assistants };
}

/** fingerprints[i] covers system, tools and messages[0..i-1]; thinking is not compared as content by the API. */
function prefixFingerprints(system: string, tools: unknown[], messages: Message[]): string[] {
  const hash = sha256().update(stableStringify({ system, tools }));
  const out: string[] = [];
  for (const message of messages) {
    out.push(hash.copy().digest('hex'));
    hash.update(stableStringify({ role: message.role, content: message.content.filter((b) => !isThinking(b)) }));
  }
  out.push(hash.copy().digest('hex'));
  return out;
}

/** Drops thinking from every assistant turn up to the newest one whose prefix changed, leaving the newest valid run. */
function dropStaleThinking(messages: Message[], assistants: AssistantSlot[], prefixes: string[]): void {
  let cut = -1;
  for (const slot of assistants) {
    const message = messages[slot.index]!;
    if (slot.prefix !== undefined && slot.prefix !== prefixes[slot.index] && message.content.some(isThinking)) cut = slot.index;
  }
  for (const slot of assistants) {
    if (slot.index > cut) break;
    const message = messages[slot.index]!;
    message.content = message.content.filter((b) => !isThinking(b));
  }
}

function hasImage(block: Block): boolean {
  if (block.type === 'image') return true;
  return block.type === 'tool_result' && Array.isArray(block.content) && block.content.some((b) => isRecord(b) && b.type === 'image');
}

/** Pruning only ever rewrites images, so everything before the oldest surviving image is stable. */
function markStablePrefix(messages: Message[]): void {
  const firstImage = messages.findIndex((m) => m.role === 'user' && m.content.some(hasImage));
  const end = firstImage === -1 ? messages.length : firstImage;
  for (let i = end - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'user') continue;
    const last = message.content[message.content.length - 1];
    if (last) last.cache_control = EPHEMERAL;
    return;
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parseMessage(json: unknown, req: CompletionRequest, prefix: string): CompletionResponse {
  if (!isRecord(json) || !Array.isArray(json.content)) {
    throw new ProviderResponseError('anthropic', 'Messages response has no content array');
  }
  const content = json.content.filter((b): b is Block => isRecord(b) && typeof b.type === 'string');
  const text = content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
  const toolCalls: ToolCall[] = content
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: String(b.id), name: String(b.name), args: parseToolArgs(b.input) }));
  const usage = isRecord(json.usage) ? json.usage : {};
  const details = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const cacheRead = num(usage.cache_read_input_tokens);
  const state: AnthropicState = { adapter: STATE, content, prefix };
  return {
    text,
    toolCalls,
    usage: {
      // "Total input tokens in a request is the summation of input_tokens, cache_creation_input_tokens, and cache_read_input_tokens."
      inputTokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + cacheRead,
      outputTokens: num(usage.output_tokens),
      cachedInputTokens: cacheRead,
      reasoningTokens: num(details.thinking_tokens),
    },
    snapshot: typeof json.model === 'string' ? json.model : req.model.model,
    stopReason: typeof json.stop_reason === 'string' ? json.stop_reason : 'unknown',
    providerState: state,
  };
}

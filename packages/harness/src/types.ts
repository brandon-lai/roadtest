/**
 * The harness contract. Products (the benchmark, later Formula AI) supply an
 * Environment with tool schemas; the harness talks to every provider through
 * one adapter interface and never knows what the tools do.
 */

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'xai' | 'openrouter' | 'mock';

/** JSON Schema for an object of tool arguments. Keep to the portable subset. */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: (string | number)[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export type Part =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      mediaType: 'image/png';
      /** Base64 without a data: prefix. */
      base64: string;
      /** Run-log frame id, so a transcript can point at the frame file instead of embedding it. */
      frameId?: string;
    };

export interface ToolCall {
  /** Provider-issued id, or synthesised when the provider has none. */
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolOutcome {
  parts: Part[];
  isError?: boolean;
}

export type Turn =
  | { role: 'user'; parts: Part[] }
  | {
      role: 'assistant';
      text: string;
      toolCalls: ToolCall[];
      /**
       * Opaque provider items needed to continue the conversation faithfully:
       * OpenAI reasoning items, Gemini thought signatures. Only the adapter that
       * produced it reads it.
       */
      providerState?: unknown;
    }
  | { role: 'tool'; results: Array<{ call: ToolCall; outcome: ToolOutcome }> };

export interface ModelRef {
  provider: ProviderId;
  /** The id sent to the API: a dated snapshot wherever the provider offers one. */
  model: string;
  /** Display name, e.g. "Claude Fable 5.1". */
  label: string;
  /** "provider-default", or a provider-specific effort string. Always logged. */
  reasoning: string;
}

export interface CompletionRequest {
  model: ModelRef;
  system: string;
  turns: Turn[];
  tools: ToolSpec[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
}

export interface CompletionResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  /** The model id the provider reports having served. */
  snapshot: string;
  stopReason: string;
  providerState?: unknown;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

/** Why the harness, rather than the environment, ended an attempt. */
export type HarnessStop =
  | { kind: 'refused'; text: string }
  | { kind: 'token_limit'; used: number }
  | { kind: 'turn_limit'; turns: number }
  | { kind: 'spend_cap'; provider: ProviderId; spentUsd: number }
  | { kind: 'provider_error'; message: string }
  | { kind: 'aborted'; message: string };

/**
 * What a product hands the harness. Tool execution, timing (paused or
 * real-time) and scoring all live behind this interface.
 */
export interface Environment {
  readonly system: string;
  readonly tools: ToolSpec[];
  /** Tool names that read the world (think time is measured from their results). */
  readonly observeTools: string[];
  /** Tool names that act (think time is measured up to these calls). */
  readonly commandTools: string[];
  opening(): Promise<Part[]>;
  execute(call: ToolCall): Promise<ToolOutcome>;
  isDone(): boolean;
  /** Real-time mode: the attempt can end while the model is thinking. */
  onDone(listener: () => void): void;
  /** The harness ended the attempt (refusal, limits, provider failure). */
  abort(stop: HarnessStop): void;
}

export interface Pricing {
  /** USD per million input tokens; null when not yet published in config. */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  cachedInputPerMTok?: number | null;
}

export type TranscriptEvent =
  | { t: number; kind: 'request'; turn: number; images: number; droppedImages: number }
  | { t: number; kind: 'response'; turn: number; text: string; toolCalls: ToolCall[]; usage: Usage; snapshot: string; stopReason: string; latencyMs: number }
  | { t: number; kind: 'tool_result'; turn: number; call: ToolCall; outcome: ToolOutcome }
  | { t: number; kind: 'retry'; turn: number; attempt: number; reason: string; waitMs: number }
  | { t: number; kind: 'nudge'; turn: number; text: string }
  | { t: number; kind: 'stop'; reason: string };

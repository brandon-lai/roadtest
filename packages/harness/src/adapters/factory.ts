import type { ProviderAdapter, ProviderId } from '../types';
import { AnthropicAdapter, type AnthropicAdapterOptions } from './anthropic';
import { ChatCompletionsAdapter, type ChatCompletionsAdapterOptions } from './chat-completions';
import { GeminiAdapter, type GeminiAdapterOptions } from './gemini';
import { MockAdapter, type MockPolicy } from './mock';
import { OpenAIResponsesAdapter, type OpenAIResponsesAdapterOptions } from './openai-responses';

export interface AdapterOptionsByProvider {
  anthropic: AnthropicAdapterOptions;
  openai: Omit<OpenAIResponsesAdapterOptions, 'provider'>;
  google: GeminiAdapterOptions;
  /** Responses by default (xAI's recommended API); `api: 'chat-completions'` for the deprecated endpoint. */
  xai:
    | (Omit<OpenAIResponsesAdapterOptions, 'provider'> & { api?: 'responses' })
    | (Omit<ChatCompletionsAdapterOptions, 'provider'> & { api: 'chat-completions' });
  openrouter: Omit<ChatCompletionsAdapterOptions, 'provider'>;
  mock: { policy: MockPolicy };
}

export function createAdapter<P extends ProviderId>(provider: P, options?: AdapterOptionsByProvider[P]): ProviderAdapter {
  switch (provider) {
    case 'anthropic':
      return new AnthropicAdapter(options as AnthropicAdapterOptions | undefined);
    case 'openai':
      return new OpenAIResponsesAdapter({ ...(options as AdapterOptionsByProvider['openai'] | undefined), provider: 'openai' });
    case 'google':
      return new GeminiAdapter(options as GeminiAdapterOptions | undefined);
    case 'xai': {
      const xai = (options ?? {}) as AdapterOptionsByProvider['xai'];
      if (xai.api === 'chat-completions') {
        const { api: _api, ...rest } = xai;
        return new ChatCompletionsAdapter({ ...rest, provider: 'xai' });
      }
      const { api: _api, ...rest } = xai;
      return new OpenAIResponsesAdapter({ ...rest, provider: 'xai' });
    }
    case 'openrouter':
      return new ChatCompletionsAdapter({ ...(options as AdapterOptionsByProvider['openrouter'] | undefined), provider: 'openrouter' });
    case 'mock': {
      const mock = options as AdapterOptionsByProvider['mock'] | undefined;
      if (!mock?.policy) throw new Error('createAdapter("mock") needs { policy }');
      return new MockAdapter(mock.policy);
    }
    default:
      throw new Error(`unknown provider ${String(provider)}`);
  }
}

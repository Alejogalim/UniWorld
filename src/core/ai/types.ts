import type { Provider } from '../contracts';

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface SearchHit {
  url: string;
  title: string;
  /** Text the quote checker will search. Exa highlights, `[...]` separated. */
  text: string;
}

export interface SearchOptions {
  allowedDomains?: string[];
  maxResults?: number;
  maxCharacters?: number;
  signal?: AbortSignal;
}

/** Token accounting a provider reports, mapped from its own field names. */
export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

/** A JSON Schema for structured output, derived from the Zod schema the reply is validated against. */
export interface JsonSchemaSpec {
  /** Stable name the provider uses for the schema (letters, digits, underscores). */
  name: string;
  schema: Record<string, unknown>;
}

export interface StreamFinish {
  /** `length` means the reply hit `max_tokens`. */
  finishReason: string | null;
  usage?: TokenUsage;
}

export interface ChatOptions {
  model?: string;
  /** OpenRouter fallback chain, tried in order when the primary model fails. */
  models?: string[];
  temperature?: number;
  maxTokens?: number;
  /** `off` turns hidden reasoning off; a level enables it at that effort. */
  reasoning?: 'off' | 'low' | 'medium' | 'high';
  /** Counselor session id: lets the provider route and cache per conversation. */
  sessionId?: string | number;
  /** Mark the stable system prefix cacheable (Anthropic `cache_control`). */
  cacheSystem?: boolean;
  /** Ask the provider for a JSON object when supported. */
  json?: boolean;
  /** When present, ask for this exact JSON Schema (falls back to `json_object`). */
  jsonSchema?: JsonSchemaSpec;
  signal?: AbortSignal;
  /** Called for every streamed token when streaming is requested. */
  onToken?: (token: string) => void;
  onUsage?: (usage: TokenUsage) => void;
  /** Reports the provider's finish reason so a cut-off reply is not stored as an answer. */
  onFinish?: (finish: StreamFinish) => void;
}

export interface AiClient {
  readonly provider: Provider;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  /** Same as chat but forwards tokens to `onToken` when the provider supports it. */
  stream(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  /** Web search; only OpenRouter implements this. */
  search(queries: string[], options?: SearchOptions): Promise<SearchHit[]>;
  testConnection(): Promise<{ ok: boolean; error?: string }>;
}

export interface AiClientConfig {
  apiKey: string;
  model?: string;
}

import type { Provider } from '../contracts';
import {
  COMMANDCODE_BASE_URL,
  COMMANDCODE_MODEL,
  COMMANDCODE_MODELS_URL,
  COMMANDCODE_USER_AGENT,
  STREAM_IDLE_TIMEOUT_MS,
} from '../config';
import type { HttpClient } from '../ports';
import {
  consumeSseDetailed,
  extractContent,
  extractUsage,
  ProviderError,
  readError,
  withTimeoutSignal,
} from './transport';
import type { AiClient, ChatMessage, ChatOptions, SearchHit, SearchOptions } from './types';

export interface CommandCodeOptions {
  http: HttpClient;
  apiKey: string;
  model?: string;
  /** Used when a call passes no per-call signal. */
  signal?: AbortSignal;
}

/**
 * CommandCode GOAT gateway (OpenAI-compatible): `POST /chat/completions` with a
 * bearer key and `x-cmd-zdr: 1`, which enforces zero data retention per request.
 * Used for the JSON jobs (careers, notes, plan, rank, extract); the chat path
 * stays on OpenRouter until CommandCode latency is measured (plan 43).
 */
export class CommandCodeClient implements AiClient {
  readonly provider: Provider = 'commandcode';
  private readonly http: HttpClient;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly signal?: AbortSignal;

  constructor(options: CommandCodeOptions) {
    this.http = options.http;
    this.apiKey = options.apiKey;
    this.model = options.model || COMMANDCODE_MODEL;
    this.signal = options.signal;
  }

  private headers(json = true): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'x-cmd-zdr': '1',
      'User-Agent': COMMANDCODE_USER_AGENT,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  private post(body: Record<string, unknown>, signal?: AbortSignal) {
    return this.http.fetch(`${COMMANDCODE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal,
    });
  }

  private body(
    messages: ChatMessage[],
    options: ChatOptions,
    stream: boolean,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: options.model ?? this.model,
      messages,
      temperature: options.temperature ?? (stream ? 0.7 : 0.2),
      max_tokens: options.maxTokens ?? (stream ? 1200 : 2000),
    };
    // OpenAI's top-level `reasoning_effort`, with CommandCode's own `off` value (docs: Provider
    // API, `/chat/completions`). OpenRouter's `reasoning: { effort }` object is not read here,
    // so sending it would have left reasoning on when `off` was asked for.
    if (options.reasoning) body.reasoning_effort = options.reasoning;
    if (options.json) body.response_format = { type: 'json_object' };
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    return body;
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    if (options.onToken) return this.stream(messages, options);

    const primary = options.model ?? this.model;
    const models = [primary, ...(options.models ?? []).filter((model) => model && model !== primary)];
    let lastError: ProviderError | null = null;
    for (const model of models) {
      const body = this.body(messages, { ...options, model }, false);
      let response = await this.post(body, withTimeoutSignal(options.signal ?? this.signal));
      // Not every model behind the gateway accepts a reasoning level or response_format (a model
      // that cannot stop thinking refuses `off` with 400); drop one optional field and retry.
      while (!response.ok && response.status === 400) {
        if (body.reasoning_effort !== undefined) delete body.reasoning_effort;
        else if (body.response_format) delete body.response_format;
        else break;
        response = await this.post(body, withTimeoutSignal(options.signal ?? this.signal));
      }
      if (!response.ok) {
        lastError = new ProviderError(await readError(response), response.status);
        // A dead upstream or a rate limit may belong to this model alone: try the next one.
        if (response.status === 404 || response.status === 429 || response.status >= 500) continue;
        throw lastError;
      }

      const payload: unknown = await response.json();
      const extracted = extractContent(payload);
      const usage = extractUsage(payload);
      if (usage) options.onUsage?.(usage);
      options.onFinish?.({ finishReason: extracted.finishReason, usage });
      return extracted.content;
    }
    throw lastError ?? new ProviderError('CommandCode returned no response', 502);
  }

  async stream(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const onToken = options.onToken;
    if (!onToken) {
      const { onToken: _ignored, ...rest } = options;
      return this.chat(messages, rest);
    }

    const primary = options.model ?? this.model;
    const models = [primary, ...(options.models ?? []).filter((model) => model && model !== primary)];
    // Nothing has streamed yet when the response status is an error, so the next
    // model in the chain can answer instead (plan W4.1).
    let body = this.body(messages, options, true);
    let response = await this.post(body, options.signal ?? this.signal);
    for (const model of models.slice(1)) {
      if (response.ok) break;
      if (response.status !== 404 && response.status !== 429 && response.status < 500) break;
      body = this.body(messages, { ...options, model }, true);
      response = await this.post(body, options.signal ?? this.signal);
    }
    if (!response.ok) throw new ProviderError(await readError(response), response.status);
    const completion = await consumeSseDetailed(response, {
      onToken,
      idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
      signal: options.signal ?? this.signal,
      onUsage: options.onUsage,
    });
    options.onFinish?.({ finishReason: completion.finishReason, usage: completion.usage });
    return completion.content;
  }

  /** CommandCode has no web search; the finder never routes here (OpenRouter does search). */
  async search(_queries: string[], _options: SearchOptions = {}): Promise<SearchHit[]> {
    return [];
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const response = await this.http.fetch(COMMANDCODE_MODELS_URL, {
        method: 'GET',
        headers: this.headers(false),
      });
      if (response.ok) return { ok: true };
      if (response.status === 404 || response.status === 405) {
        const fallback = await this.post({
          model: this.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        });
        return fallback.ok ? { ok: true } : { ok: false, error: await readError(fallback) };
      }
      return { ok: false, error: await readError(response) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

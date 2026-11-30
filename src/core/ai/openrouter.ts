import type { Provider } from '../contracts';
import {
  DEFAULT_MODEL,
  OPENROUTER_BASE_URL,
  SEARCH_MAX_CHARACTERS,
  SEARCH_MAX_RESULTS_PER_QUERY,
  STREAM_IDLE_TIMEOUT_MS,
} from '../config';
import { canonicalJson, normalizeUrl } from '../normalize';
import type { HttpClient } from '../ports';
import {
  consumeSseDetailed,
  extractContent,
  extractUsage,
  ProviderError,
  readError,
  withRetry,
  withTimeoutSignal,
} from './transport';
import type { AiClient, ChatMessage, ChatOptions, SearchHit, SearchOptions } from './types';

export interface OpenRouterOptions {
  http: HttpClient;
  apiKey: string;
  model?: string;
  /** Used when a call passes no per-call signal (e.g. the finder's stop button). */
  signal?: AbortSignal;
}

interface UrlCitation {
  url?: string;
  title?: string;
  content?: string;
  start_index?: number;
  end_index?: number;
}

interface Annotation {
  type?: string;
  url?: string;
  title?: string;
  content?: string;
  url_citation?: UrlCitation;
}

/**
 * Search hits from the provider's annotations.
 *
 * `url_citation.content` / `annotation.content` is the snippet the search engine
 * (Exa) returned for that URL — real page text, so it stays quotable.
 * `start_index`/`end_index` point into the *model's own reply*, so that text is
 * deliberately NOT used: a hit built from it would let the model's prose
 * validate itself. Hits without an engine snippet carry an empty `text`.
 */
function citationsFrom(payload: unknown): SearchHit[] {
  const { annotations } = extractContent(payload);
  const hits: SearchHit[] = [];
  for (const raw of annotations) {
    const annotation = raw as Annotation;
    const citation = annotation.url_citation;
    const url = citation?.url ?? annotation.url;
    if (!url) continue;
    const content = citation?.content ?? annotation.content ?? '';
    hits.push({
      url,
      title: citation?.title ?? annotation.title ?? url,
      text: content,
    });
  }
  return hits;
}

/**
 * Last-resort fallback when the provider returns links in the markdown body.
 * Only the URL and link text are kept: the surrounding prose is the model's own
 * reply, so these hits can be fetched for evidence but never quoted directly.
 */
function markdownLinks(text: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const regex = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)/g;
  for (const match of text.matchAll(regex)) {
    const title = match[1] ?? '';
    const url = match[2];
    if (!url) continue;
    hits.push({ url, title: title || url, text: '' });
  }
  return hits;
}

/**
 * Routing preferences (plan 43). `data_collection: "deny"` is the new home of
 * the old `zdr: true`; `sort: "latency"` picks the fastest healthy provider
 * instead of whichever the router likes today.
 */
function providerPrefs(requireParameters = false): Record<string, unknown> {
  return {
    data_collection: 'deny',
    sort: 'latency',
    ...(requireParameters ? { require_parameters: true } : {}),
  };
}

function reasoningPref(effort: ChatOptions['reasoning']): Record<string, unknown> | null {
  if (!effort) return null;
  return { effort: effort === 'off' ? 'none' : effort };
}

function responseFormat(options: ChatOptions): Record<string, unknown> | undefined {
  if (options.jsonSchema) {
    return {
      type: 'json_schema',
      json_schema: {
        name: options.jsonSchema.name,
        strict: true,
        schema: options.jsonSchema.schema,
      },
    };
  }
  if (options.json) return { type: 'json_object' };
  return undefined;
}

export class OpenRouterClient implements AiClient {
  readonly provider: Provider = 'openrouter';
  private readonly http: HttpClient;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly signal?: AbortSignal;

  constructor(options: OpenRouterOptions) {
    this.http = options.http;
    this.apiKey = options.apiKey;
    this.model = options.model || DEFAULT_MODEL;
    this.signal = options.signal;
  }

  private headers(json = true): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      'HTTP-Referer': 'https://github.com/Alejogalim/UniWorld',
      'X-Title': 'UniWorld',
    };
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal) {
    return this.http.fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal,
    });
  }

  /** The request body for one call; shared by chat and stream. */
  private body(
    messages: ChatMessage[],
    options: ChatOptions,
    stream: boolean,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: options.model ?? this.model,
      messages: this.requestMessages(messages, options),
      temperature: options.temperature ?? (stream ? 0.6 : 0.2),
      max_tokens: options.maxTokens ?? (stream ? 1200 : 2000),
      provider: providerPrefs(Boolean(options.jsonSchema)),
    };
    if (options.models?.length) body.models = options.models;
    const reasoning = reasoningPref(options.reasoning);
    if (reasoning) body.reasoning = reasoning;
    if (options.sessionId !== undefined) body.session_id = String(options.sessionId);
    const format = responseFormat(options);
    if (format) body.response_format = format;
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    return body;
  }

  /**
   * Marks the stable system prefix cacheable (Anthropic `cache_control`).
   * Other providers ignore the part, so this never breaks a fallback.
   */
  private requestMessages(messages: ChatMessage[], options: ChatOptions): unknown[] {
    if (!options.cacheSystem || messages[0]?.role !== 'system') return messages;
    return messages.map((message, index) =>
      index === 0
        ? {
            role: 'system',
            content: [
              { type: 'text', text: message.content, cache_control: { type: 'ephemeral' } },
            ],
          }
        : message,
    );
  }

  /** Downgrades structured output when a model cannot honour it: json_schema → json_object → plain. */
  private downgradeFormat(body: Record<string, unknown>): boolean {
    const format = body.response_format as { type?: string } | undefined;
    if (!format) return false;
    if (format.type === 'json_schema') body.response_format = { type: 'json_object' };
    else delete body.response_format;
    // A schema-bound route also asked for parameter matching; drop it with the schema.
    const provider = body.provider as Record<string, unknown> | undefined;
    if (provider) delete provider.require_parameters;
    return true;
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    if (options.onToken) return this.stream(messages, options);

    const body = this.body(messages, options, false);
    let response = await this.post(body, withTimeoutSignal(options.signal ?? this.signal));
    // Some models reject json_schema (or any response_format) with 400; step down, never swallow the call.
    const rejectable = (status: number) => status === 400 || status === 404 || status === 422;
    for (let attempt = 0; !response.ok && rejectable(response.status) && attempt < 2; attempt++) {
      if (!this.downgradeFormat(body)) break;
      response = await this.post(body, withTimeoutSignal(options.signal ?? this.signal));
    }
    if (!response.ok) {
      throw new ProviderError(await readError(response), response.status);
    }
    const payload: unknown = await response.json();
    const extracted = extractContent(payload);
    const usage = extractUsage(payload);
    if (usage) options.onUsage?.(usage);
    options.onFinish?.({ finishReason: extracted.finishReason, usage });
    return extracted.content;
  }

  async stream(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const onToken = options.onToken;
    if (!onToken) {
      const { onToken: _ignored, ...rest } = options;
      return this.chat(messages, rest);
    }

    const body = this.body(messages, options, true);
    // No wall-clock cap for streaming: the idle watchdog and the caller's abort end it.
    const response = await this.post(body, options.signal ?? this.signal);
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

  private async searchOne(query: string, options: SearchOptions): Promise<SearchHit[]> {
    const maxResults = options.maxResults ?? SEARCH_MAX_RESULTS_PER_QUERY;
    const system =
      'You are a web search executor. Search the web for the query. ' +
      'Do not answer the question and do not add facts. Reply with one short sentence.';
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: `Search the web for: ${query}` },
    ];

    const plugin: Record<string, unknown> = {
      id: 'web',
      engine: 'exa',
      max_results: maxResults,
    };
    // The web plugin's schema key is `include_domains` (`allowed_domains` is the
    // server tool's; an unknown key is ignored, so the filter never applied).
    if (options.allowedDomains?.length) plugin.include_domains = options.allowedDomains;

    const base: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: 0,
      max_tokens: 300,
      plugins: [plugin],
      provider: providerPrefs(),
    };
    if (options.maxCharacters ?? SEARCH_MAX_CHARACTERS) {
      base.web_search_options = {
        search_context_size: 'medium',
      };
    }

    let response = await withRetry(() => this.post(base, withTimeoutSignal(options.signal ?? this.signal)), {
      signal: options.signal,
    });
    if (!response.ok && response.status === 400) {
      delete base.web_search_options;
      response = await this.post(base, withTimeoutSignal(options.signal ?? this.signal));
    }
    if (!response.ok && response.status === 400) {
      return this.searchWithServerTool(messages, maxResults, options);
    }
    if (!response.ok) throw new ProviderError(await readError(response), response.status);

    const payload: unknown = await response.json();
    const hits = citationsFrom(payload);
    if (hits.length > 0) return hits;

    return this.searchWithServerTool(messages, maxResults, options);
  }

  private async searchWithServerTool(
    messages: ChatMessage[],
    maxResults: number,
    options: SearchOptions,
  ): Promise<SearchHit[]> {
    const toolBody: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: 0,
      max_tokens: 600,
      tools: [
        {
          type: 'openrouter:web_search',
          parameters: {
            engine: 'exa',
            max_results: maxResults,
            ...(options.allowedDomains?.length
              ? { allowed_domains: options.allowedDomains }
              : {}),
          },
        },
      ],
      provider: providerPrefs(),
    };
    const toolResponse = await this.post(toolBody, withTimeoutSignal(options.signal ?? this.signal));
    if (!toolResponse.ok) {
      return markdownLinks(
        await toolResponse.text().catch(() => ''),
      );
    }
    const toolPayload: unknown = await toolResponse.json();
    const toolContent = extractContent(toolPayload).content;
    const toolHits = citationsFrom(toolPayload);
    return toolHits.length > 0 ? toolHits : markdownLinks(toolContent);
  }

  async search(queries: string[], options: SearchOptions = {}): Promise<SearchHit[]> {
    const byUrl = new Map<string, SearchHit>();
    for (const query of queries) {
      const hits = await this.searchOne(query, options);
      for (const hit of hits) {
        const key = normalizeUrl(hit.url);
        const existing = byUrl.get(key);
        if (existing) {
          const merged = `${existing.text}\n${hit.text}`.trim();
          if (merged !== existing.text) existing.text = merged;
        } else {
          byUrl.set(key, { ...hit });
        }
      }
    }
    return [...byUrl.values()];
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const response = await this.http.fetch(`${OPENROUTER_BASE_URL}/key`, {
        method: 'GET',
        headers: this.headers(false),
      });
      if (response.ok) return { ok: true };
      if (response.status === 404 || response.status === 405) {
        const fallback = await this.post({
          model: this.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          provider: providerPrefs(),
        });
        return fallback.ok ? { ok: true } : { ok: false, error: await readError(fallback) };
      }
      return { ok: false, error: await readError(response) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Stable cache key helper for tests and debugging. */
  static key(messages: ChatMessage[]): string {
    return canonicalJson(messages);
  }
}

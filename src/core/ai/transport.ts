import type { HttpResponseLike } from '../ports';

/**
 * Adds a wall-clock cap to a provider call so a stalled request cannot hang a
 * whole search. Falls back to the caller's signal where `AbortSignal.any` is
 * unavailable.
 */
export function withTimeoutSignal(signal?: AbortSignal, ms = 90_000): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
// lib.dom typing predates AbortSignal.any on this target; the shape is checked at use.
const signalAny = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
if (!signalAny) {
  if (!ANY_WARNED) {
    ANY_WARNED = true;
    console.warn('AbortSignal.any unavailable; provider 90s cap disabled on this webview.');
  }
  return signal;
}
return signalAny([signal, timeout]);
}

/** Warned once per session: the fallback is silent otherwise. */
let ANY_WARNED = false;

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAfter?: string | null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export async function readError(response: HttpResponseLike): Promise<string> {
  try {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string') return parsed.error;
      if (parsed.error?.message) return parsed.error.message;
      if (parsed.message) return parsed.message;
    } catch {
      // not JSON
    }
    return body.slice(0, 500) || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

export interface ExtractedContent {
  content: string;
  annotations: unknown[];
  /** `length` means the reply was cut off by the token budget. */
  finishReason: string | null;
  /** Reasoning models put their scratchpad here; never used as the answer. */
  reasoning: string;
}

export function extractContent(payload: unknown): ExtractedContent {
  const root = payload as {
    choices?: {
      finish_reason?: string | null;
      message?: {
        content?: string | null;
        annotations?: unknown[];
        reasoning_content?: string | null;
        reasoning?: string | null;
      };
      delta?: { content?: string | null };
    }[];
  };
  const choice = root.choices?.[0];
  const message = choice?.message;
  return {
    content: message?.content ?? '',
    annotations: message?.annotations ?? [],
    finishReason: choice?.finish_reason ?? null,
    reasoning: message?.reasoning_content ?? message?.reasoning ?? '',
  };
}

/** True when the reply is unusable: empty content or cut off by `max_tokens`. */
export function looksTruncated(content: string, finishReason: string | null): boolean {
  return content.trim().length === 0 || finishReason === 'length';
}

interface SseChunk {
  choices?: { delta?: { content?: string | null } }[];
}

/**
 * Reads an SSE response token by token. Falls back to a single text body when
 * the adapter cannot expose a stream (some Tauri http builds).
 */
export async function consumeSse(
  response: HttpResponseLike,
  onToken: (token: string) => void,
): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    // Some adapters (notably tauri-plugin-http) do not expose a stream body,
    // but the full SSE payload is still available as text.
    if (/^\s*data:/m.test(text)) {
      let full = '';
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const chunk = JSON.parse(data) as SseChunk;
          const token = chunk.choices?.[0]?.delta?.content ?? '';
          if (token) {
            full += token;
            onToken(token);
          }
        } catch {
          // ignore malformed lines
        }
      }
      if (full) return full;
    }
    try {
      const payload: unknown = JSON.parse(text);
      const content = extractContent(payload).content;
      if (content) onToken(content);
      return content;
    } catch {
      return '';
    }
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const chunk = JSON.parse(data) as SseChunk;
        const token = chunk.choices?.[0]?.delta?.content ?? '';
        if (token) {
          full += token;
          onToken(token);
        }
      } catch {
        // Ignore keep-alive and malformed lines.
      }
    }
  }

  const tail = buffer.trim();
  if (tail.startsWith('data:')) {
    const data = tail.slice(5).trim();
    if (data && data !== '[DONE]') {
      try {
        const chunk = JSON.parse(data) as SseChunk;
        const token = chunk.choices?.[0]?.delta?.content ?? '';
        if (token) {
          full += token;
          onToken(token);
        }
      } catch {
        // ignore
      }
    }
  }

  return full;
}

export interface RetryOptions {
  signal?: AbortSignal;
  attempts?: number;
  /** Injectable sleep so tests do not wait real time. */
  sleep?: (ms: number) => Promise<void>;
}

/** Parse an HTTP-date or seconds value into a millisecond delay, capped at 30s. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, seconds * 1000);
  }
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.min(30_000, Math.max(0, date - now));
  }
  return 0;
}

function retryable(error: unknown): boolean {
  if (error instanceof ProviderError) {
    return error.status !== undefined && (error.status >= 500 || error.status === 429);
  }
  // Node/Bun network failures surface as TypeError('fetch failed'); the cause
  // carries the real errno. Transport-level failures are worth one more try.
  return error instanceof TypeError;
}

const RETRY_BASE_MS = 1_000;

/**
 * Retries a provider call on 5xx, 429 (honouring `retry-after`, capped at 30s)
 * and fetch-level TypeErrors. Never retries other 4xx, and never once the
 * signal aborted: an abort must surface immediately.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 3;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (options.signal?.aborted) {
        const reason = options.signal.reason;
        throw reason !== undefined && reason !== null ? reason : error;
      }
      if (attempt + 1 >= attempts || !retryable(error)) throw error;
      const delay = Math.max(
        error instanceof ProviderError ? parseRetryAfter(error.retryAfter) : 0,
        RETRY_BASE_MS * 2 ** attempt,
      );
      await sleep(delay);
      if (options.signal?.aborted) {
        const reason = options.signal.reason;
        throw reason !== undefined && reason !== null ? reason : new Error('Search stopped.');
      }
    }
  }
}

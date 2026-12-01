import type { HttpResponseLike } from '../ports';
import type { TokenUsage } from './types';

type AnySignal = (signals: AbortSignal[]) => AbortSignal;

/** `AbortSignal.any` when this webview has it; lib.dom typing on this target predates it. */
function anySignal(): AnySignal | undefined {
  const candidate: unknown = Reflect.get(AbortSignal, 'any');
  return typeof candidate === 'function' ? (candidate as AnySignal) : undefined;
}

/**
 * One signal that aborts when any input does. The fallback (older webview) forwards the first
 * abort with its reason, so callers still see the caller's `AbortError` or the timeout's.
 */
export function combineSignals(first: AbortSignal, ...others: (AbortSignal | undefined)[]): AbortSignal {
  const present = [first, ...others.filter((signal): signal is AbortSignal => signal !== undefined)];
  if (present.length === 1) return first;
  const any = anySignal();
  if (any) return any(present);
  const controller = new AbortController();
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

/**
 * Adds a wall-clock cap to a provider call so a stalled request cannot hang a
 * whole search. Falls back to a forwarding controller where `AbortSignal.any` is
 * unavailable.
 */
export function withTimeoutSignal(signal?: AbortSignal, ms = 90_000): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? combineSignals(signal, timeout) : timeout;
}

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
  choices?: {
    delta?: { content?: string | null };
    message?: { content?: string | null };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
    cost_usd?: number;
  } | null;
  error?: unknown;
  type?: string;
  message?: string;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Maps OpenAI-style and OpenRouter-style usage fields onto one shape. */
function usageFrom(chunk: SseChunk): TokenUsage | undefined {
  const usage = chunk.usage;
  if (!usage || typeof usage !== 'object') return undefined;
  const mapped: TokenUsage = {
    promptTokens: numberOrUndefined(usage.prompt_tokens),
    completionTokens: numberOrUndefined(usage.completion_tokens),
    totalTokens: numberOrUndefined(usage.total_tokens),
    costUsd: numberOrUndefined(usage.cost) ?? numberOrUndefined(usage.cost_usd),
  };
  return Object.values(mapped).some((value) => value !== undefined) ? mapped : undefined;
}

/** Usage from a non-streamed completion payload, when the provider reports it. */
export function extractUsage(payload: unknown): TokenUsage | undefined {
  return usageFrom(payload as SseChunk);
}

/** The message of an in-stream error frame (`{"error": …}` or `{"type":"error"}`), or null. */
function streamError(chunk: SseChunk): string | null {
  if (chunk.error !== undefined && chunk.error !== null) {
    if (typeof chunk.error === 'string') return chunk.error;
    const nested = chunk.error as { message?: unknown; code?: unknown } | null;
    if (typeof nested?.message === 'string') return nested.message;
    if (typeof nested?.code === 'string') return nested.code;
    return 'The AI provider reported an error mid-reply.';
  }
  if (chunk.type === 'error') {
    return typeof chunk.message === 'string' && chunk.message.trim()
      ? chunk.message
      : 'The AI provider reported an error mid-reply.';
  }
  return null;
}

function abortReason(signal: AbortSignal): unknown {
  const reason = signal.reason;
  if (reason !== undefined && reason !== null) return reason;
  // Older webviews expose no reason; a named error keeps the caller's abort check meaningful.
  const error = new Error('Aborted.');
  error.name = 'AbortError';
  return error;
}

/** Rejects as soon as `signal` aborts; a stream read may not observe the signal on its own. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

export interface ConsumeSseOptions {
  onToken: (token: string) => void;
  /** No bytes for this long means the stream is dead. `0` disables the watchdog. */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onUsage?: (usage: TokenUsage) => void;
}

export interface SseCompletion {
  content: string;
  finishReason: string | null;
  usage?: TokenUsage;
}

function applyChunk(chunk: SseChunk, state: SseCompletion, options: ConsumeSseOptions): void {
  const error = streamError(chunk);
  if (error !== null) throw new ProviderError(error);
  const choice = chunk.choices?.[0];
  const token = choice?.delta?.content ?? choice?.message?.content ?? '';
  if (token) {
    state.content += token;
    options.onToken(token);
  }
  if (choice?.finish_reason) state.finishReason = choice.finish_reason;
  const usage = usageFrom(chunk);
  if (usage) {
    state.usage = usage;
    options.onUsage?.(usage);
  }
}

/**
 * Reads an SSE response token by token, with an idle watchdog and mid-stream
 * error frames surfaced as `ProviderError`. Falls back to a single text body
 * when the adapter cannot expose a stream (some Tauri http builds).
 */
export async function consumeSseDetailed(
  response: HttpResponseLike,
  options: ConsumeSseOptions,
): Promise<SseCompletion> {
  const state: SseCompletion = { content: '', finishReason: null };
  const body = response.body;
  if (!body) {
    const text = await response.text();
    // An adapter may return no stream body (a test double, or a provider that
    // buffered the reply); the full SSE payload is then still available as text.
    if (/^\s*data:/m.test(text)) {
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          applyChunk(JSON.parse(data) as SseChunk, state, options);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          // ignore malformed lines
        }
      }
      if (state.content) return state;
    }
    try {
      const payload: unknown = JSON.parse(text);
      const extracted = extractContent(payload);
      if (extracted.content) {
        state.content += extracted.content;
        options.onToken(extracted.content);
      }
      state.finishReason = extracted.finishReason;
      const usage = usageFrom(payload as SseChunk);
      if (usage) {
        state.usage = usage;
        options.onUsage?.(usage);
      }
    } catch {
      // no usable body
    }
    return state;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;
  let buffer = '';

  try {
    for (;;) {
      if (options.signal?.aborted) throw abortReason(options.signal);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const read = reader.read();
      const watched =
        idleTimeoutMs > 0
          ? Promise.race([
              read,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  // Reject first: cancelling settles the pending read and would win the race.
                  reject(new ProviderError('The AI stopped responding. Try again.'));
                  void reader.cancel().catch(() => undefined);
                }, idleTimeoutMs);
              }),
            ])
          : read;
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = options.signal ? await raceAbort(watched, options.signal) : await watched;
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          applyChunk(JSON.parse(data) as SseChunk, state, options);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          // Ignore keep-alive and malformed lines.
        }
      }
    }

    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data && data !== '[DONE]') {
        try {
          applyChunk(JSON.parse(data) as SseChunk, state, options);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          // ignore
        }
      }
    }
  } finally {
    reader.releaseLock?.();
  }

  return state;
}

/** Reads an SSE response and returns its text. */
export async function consumeSse(
  response: HttpResponseLike,
  onToken: (token: string) => void,
  options: Omit<ConsumeSseOptions, 'onToken'> = {},
): Promise<string> {
  return (await consumeSseDetailed(response, { ...options, onToken })).content;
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

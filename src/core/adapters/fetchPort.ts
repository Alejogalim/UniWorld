/**
 * Tauri implementation of the core `FetchPort`.
 *
 * Both methods go through Rust commands: `net_fetch` uses the shared reqwest client (keep-alive,
 * HTTP/2, per-host pacing, https only) and `webview_fetch` uses the hidden WebKit/WebView2 window
 * for Cloudflare-gated pages. `AbortSignal` is honoured by cancelling the matching Rust request,
 * so an aborted webview call frees the hidden window instead of waiting out its timeout.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { FetchPort, FetchResult } from '../contracts';

export interface NetFetchResponse {
  status: number;
  url: string;
  text: string;
}

interface WebviewOutcome {
  value?: unknown;
  error?: string | null;
  cancelled?: boolean;
  timed_out?: boolean;
}

export type StreamEvent =
  | { event: 'head'; status: number; url: string }
  | { event: 'chunk'; data: string }
  | { event: 'done' }
  | { event: 'error'; message: string };

export interface StreamRequest {
  url: string;
  /** The Rust side accepts GET and POST; anything else comes back as a plain error. */
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  id?: string;
}

let sequence = 0;

function requestId(kind: string): string {
  sequence += 1;
  return `${kind}-${Date.now()}-${sequence}-${Math.random().toString(36).slice(2, 8)}`;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === 'string' ? error : JSON.stringify(error));
}

export interface RequestParts {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  id?: string;
}

/**
 * One buffered request/response through the shared Rust client. `signal` cancels the Rust
 * request by id, so an aborted scrape stops on the Rust side instead of running out its timeout.
 */
export async function requestHttp(
  request: RequestParts,
  signal?: AbortSignal,
): Promise<NetFetchResponse> {
  if (signal?.aborted) throw abortReason(signal);
  const id = request.id ?? requestId('http');
  const onAbort = () => {
    void invoke('net_cancel', { id }).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await invoke<NetFetchResponse>('net_fetch', {
      url: request.url,
      method: request.method ?? 'GET',
      headers: request.headers ?? {},
      body: request.body,
      timeoutMs: request.timeoutMs,
      id,
    });
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    throw asError(error);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export class TauriFetchPort implements FetchPort {
  async http(
    url: string,
    init?: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    },
  ): Promise<FetchResult> {
    const result = await requestHttp(
      { url, method: init?.method, headers: init?.headers, body: init?.body },
      init?.signal,
    );
    return { status: result.status, url: result.url, text: result.text };
  }

  async webview(
    url: string,
    script: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<string> {
    if (opts?.signal?.aborted) throw abortReason(opts.signal);
    const id = requestId('webview');
    const onAbort = () => {
      void invoke('webview_cancel', { requestId: id }).catch(() => undefined);
    };
    opts?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const outcome = await invoke<WebviewOutcome>('webview_fetch', {
        url,
        script,
        timeoutMs: opts?.timeoutMs,
        requestId: id,
      });
      if (outcome.cancelled) {
        throw opts?.signal ? abortReason(opts.signal) : new DOMException('Aborted', 'AbortError');
      }
      if (outcome.error) throw new Error(outcome.error);
      return JSON.stringify(outcome.value ?? null);
    } catch (error) {
      if (opts?.signal?.aborted) throw abortReason(opts.signal);
      throw asError(error);
    } finally {
      opts?.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Streams a response body (the AI SSE transport). Returns when the stream ends; `signal`
 * cancels the Rust side by id.
 */
export async function streamHttp(
  request: StreamRequest,
  handlers: {
    onHead?: (status: number, url: string) => void;
    onChunk?: (text: string) => void;
    onDone?: () => void;
    onError?: (message: string) => void;
  },
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw abortReason(signal);
  const id = request.id ?? requestId('stream');
  const channel = new Channel<StreamEvent>();
  channel.onmessage = (message) => {
    if (message.event === 'head') handlers.onHead?.(message.status, message.url);
    else if (message.event === 'chunk') handlers.onChunk?.(message.data);
    else if (message.event === 'done') handlers.onDone?.();
    else handlers.onError?.(message.message);
  };
  const onAbort = () => {
    void invoke('net_cancel', { id }).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await invoke('net_stream', {
      url: request.url,
      method: request.method ?? 'GET',
      headers: request.headers ?? {},
      body: request.body,
      timeoutMs: request.timeoutMs,
      id,
      channel,
    });
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    throw asError(error);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export const tauriFetchPort = new TauriFetchPort();

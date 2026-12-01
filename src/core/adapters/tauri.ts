import type Database from '@tauri-apps/plugin-sql';
import { getDb } from '@/db/client';
import { getSecret } from '@/store/secrets';
import { useProfile } from '@/store/profile';
import { combineSignals } from '../ai/transport';
import type { Profile, Provider } from '../contracts';
import type {
  HttpClient,
  HttpRequestInit,
  HttpResponseLike,
  ProfileStore,
  SecretStore,
  SettingsStore,
  SqlClient,
} from '../ports';
import { requestHttp, streamHttp } from './fetchPort';

/** Backstop only: every caller caps its own request with an `AbortSignal`. */
const BUFFERED_TIMEOUT_MS = 120_000;

/**
 * A JSON body asking the provider to stream (`"stream": true`) is a streaming call. The AI
 * clients build such a body, so this adapter needs no extra flag on the port.
 */
function streamsBody(body: string | undefined): boolean {
  if (!body) return false;
  try {
    const payload = JSON.parse(body) as { stream?: unknown } | null;
    return payload?.stream === true;
  } catch {
    return false;
  }
}

/**
 * Network through the shared Rust client (`net_fetch` / `net_stream`), so there are no CORS
 * limits and every request is https-only, host-paced and cancellable by `AbortSignal`.
 *
 * Streaming responses are a `ReadableStream` fed by the `net_stream` channel, so SSE tokens
 * arrive as they are produced; `cancel()` on that stream aborts the Rust request.
 */
export class TauriHttpClient implements HttpClient {
  async fetch(url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    if (streamsBody(init?.body)) return this.stream(url, init);
    const result = await requestHttp(
      {
        url,
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
        timeoutMs: BUFFERED_TIMEOUT_MS,
      },
      init?.signal,
    );
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      text: async () => result.text,
      json: async () => JSON.parse(result.text) as unknown,
      body: null,
      url: result.url,
    };
  }

  /**
   * Opens the stream and returns once the response head arrives: `status` is the provider's,
   * so a 4xx is still readable through `text()` (it drains the body).
   */
  private async stream(url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    const inner = new AbortController();
    const signal = init?.signal ? combineSignals(init.signal, inner.signal) : inner.signal;
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel() {
        inner.abort(new DOMException('Aborted', 'AbortError'));
      },
    });
    let settleHead!: (response: HttpResponseLike) => void;
    let failHead!: (error: unknown) => void;
    const head = new Promise<HttpResponseLike>((resolve, reject) => {
      settleHead = resolve;
      failHead = reject;
    });
    // The head promise is awaited below; this keeps an early failure from looking unhandled.
    head.catch(() => undefined);

    const readBody = async (): Promise<string> => {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
      } finally {
        reader.releaseLock();
      }
    };

    const stop = (error: unknown) => {
      try {
        controller?.error(error);
      } catch {
        // already closed or errored
      }
      failHead(error);
    };

    void streamHttp(
      // No wall-clock cap: a long answer would be cut mid-stream. The idle watchdog in the
      // SSE reader and the caller's abort end it.
      { url, method: init?.method, headers: init?.headers, body: init?.body },
      {
        onHead(status, finalUrl) {
          settleHead({
            ok: status >= 200 && status < 300,
            status,
            url: finalUrl,
            body,
            text: readBody,
            json: async () => JSON.parse(await readBody()) as unknown,
          });
        },
        onChunk(text) {
          try {
            controller?.enqueue(encoder.encode(text));
          } catch {
            // the caller cancelled the body: the Rust request is already stopped
          }
        },
        onDone() {
          try {
            controller?.close();
          } catch {
            // already errored by a cancel
          }
        },
        onError(message) {
          stop(new Error(message));
        },
      },
      signal,
    ).catch(stop);

    return head;
  }
}

/** Wraps A's single tauri-plugin-sql handle in the core's SqlClient port. */
export class TauriSqlClient implements SqlClient {
  constructor(private readonly db: Database) {}

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.select<T[]>(sql, params);
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ lastInsertId?: number }> {
    const result = await this.db.execute(sql, params);
    return { lastInsertId: result.lastInsertId };
  }
}

export async function createTauriSqlClient(): Promise<TauriSqlClient> {
  return new TauriSqlClient(await getDb());
}

/** API keys live in the OS keychain via A's `store/secrets.ts`. */
export const tauriSecrets: SecretStore = {
  get(provider: Provider): Promise<string | null> {
    return getSecret(provider);
  },
};

/** Reads the profile loaded by A's Zustand store; loads it if needed. */
export const tauriProfile: ProfileStore = {
  /** Writes through the profile store: SQL first, then the in-memory state the core reads next turn. */
  async save(profile) {
    const patch: Partial<Profile> = {};
    if (profile.counselorFacts) patch.counselorFacts = profile.counselorFacts;
    if (profile.weights) patch.weights = profile.weights;
    await useProfile.getState().update(patch);
  },
  async get() {
    const state = useProfile.getState();
    if (!state.loaded) {
      try {
        await state.load();
      } catch {
        return null;
      }
    }
    return useProfile.getState().profile;
  },
};

/** Non-secret settings from the `settings` table (model id, default provider). */
export class TauriSettingsStore implements SettingsStore {
  async getModel(provider: Provider = 'openrouter'): Promise<string | null> {
    return this.read(provider === 'opencode' ? 'model_opencode' : 'model');
  }

  async getDefaultProvider(): Promise<Provider | null> {
    const value = await this.read('default_provider');
    return value === 'openrouter' || value === 'opencode' ? value : null;
  }

  private async read(key: string): Promise<string | null> {
    try {
      const db = await getDb();
      const rows = await db.select<{ value: string | null }[]>(
        'SELECT value FROM settings WHERE key = $1',
        [key],
      );
      return rows[0]?.value ?? null;
    } catch {
      return null;
    }
  }
}

import { describe, expect, it } from 'bun:test';
import { InMemoryCounselorStore } from '../adapters/memory';
import { notifyAiConfigChanged } from '../ai/configEvents';
import type { Profile, Provider } from '../contracts';
import type { HttpClient, HttpRequestInit, HttpResponseLike } from '../ports';
import { Counselor } from './index';

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'en',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

const REPLY = 'That sounds meaningful. What draws you to it?';

/** Records what each provider call carried, and answers both streamed and plain calls. */
class RecordingHttp implements HttpClient {
  readonly urls: string[] = [];
  readonly auth: string[] = [];
  readonly models: string[] = [];

  async fetch(url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.urls.push(url);
    this.auth.push(init?.headers?.Authorization ?? '');
    const body = JSON.parse(init?.body ?? '{}') as { model?: string; stream?: boolean };
    if (body.model) this.models.push(body.model);
    if (body.stream) {
      const event = JSON.stringify({
        choices: [{ delta: { content: REPLY }, finish_reason: 'stop' }],
      });
      const text = `data: ${event}\n\ndata: [DONE]\n\n`;
      return {
        ok: true,
        status: 200,
        text: async () => text,
        json: async () => ({}),
        body: new Response(text).body,
      };
    }
    const payload = JSON.stringify({ choices: [{ message: { content: REPLY }, finish_reason: 'stop' }] });
    return {
      ok: true,
      status: 200,
      text: async () => payload,
      json: async () => JSON.parse(payload) as unknown,
    };
  }
}

/** Deps whose keys, model and provider can change between turns, like the real settings do. */
function deps(http: HttpClient, keys: Partial<Record<Provider, string | null>>) {
  const state = { model: 'model-one', provider: 'openrouter' as Provider };
  const store = new InMemoryCounselorStore();
  const deps = {
    http,
    secrets: { get: async (provider: Provider) => keys[provider] ?? null },
    settings: {
      getModel: async () => state.model,
      getDefaultProvider: async () => state.provider,
    },
    profile: {
      get: async () => profile,
      save: async () => undefined,
    },
    counselorStore: store,
  };
  return { deps, store, state };
}

describe('Counselor job client cache', () => {
  it('drops the cached client when the model or the API key changes', async () => {
    const http = new RecordingHttp();
    const keys: Partial<Record<Provider, string | null>> = { openrouter: 'key-one' };
    const { deps: coreDeps, store, state } = deps(http, keys);
    const counselor = new Counselor(coreDeps, store);
    const { sessionId } = await counselor.start();

    await counselor.send(sessionId, 'I like building things.');
    expect(http.auth.at(-1)).toBe('Bearer key-one');
    expect(http.models.at(-1)).toBe('model-one');

    keys.openrouter = 'key-two';
    state.model = 'model-two';
    await counselor.send(sessionId, 'And I like maths.');

    expect(http.auth.at(-1)).toBe('Bearer key-one');
    expect(http.models.at(-1)).toBe('model-one');

    notifyAiConfigChanged();
    await counselor.send(sessionId, 'Both, really.');

    expect(http.auth.at(-1)).toBe('Bearer key-two');
    expect(http.models.at(-1)).toBe('model-two');
  });

  it('moves the session to the provider that still has a key after the change', async () => {
    const http = new RecordingHttp();
    const keys: Partial<Record<Provider, string | null>> = { openrouter: 'or-key' };
    const { deps: coreDeps, store } = deps(http, keys);
    const counselor = new Counselor(coreDeps, store);
    const { sessionId } = await counselor.start();

    await counselor.send(sessionId, 'I like building things.');
    expect(http.urls.at(-1)).toContain('openrouter.ai');

    keys.openrouter = null;
    keys.commandcode = 'cc-key';
    notifyAiConfigChanged();
    await counselor.send(sessionId, 'Still here.');

    expect(http.urls.at(-1)).toContain('api.commandcode.ai');
    expect(http.auth.at(-1)).toBe('Bearer cc-key');
  });
});

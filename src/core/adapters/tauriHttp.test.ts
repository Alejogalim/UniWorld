import { describe, expect, it, mock } from 'bun:test';

type StreamEvent =
  | { event: 'head'; status: number; url: string }
  | { event: 'chunk'; data: string }
  | { event: 'done' }
  | { event: 'error'; message: string };

const calls: { command: string; args: Record<string, unknown> }[] = [];
let streamEvents: StreamEvent[] = [];
let fetchResponse = { status: 200, url: 'https://api.test/final', text: '{"ok":true}' };
let streamFailure: string | null = null;

class FakeChannel<T> {
  onmessage: ((message: T) => void) | null = null;
}

mock.module('@tauri-apps/api/core', () => ({
  Channel: FakeChannel,
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === 'net_fetch') return fetchResponse;
    if (command === 'net_stream') {
      if (streamFailure) throw streamFailure;
      const channel = args.channel as FakeChannel<StreamEvent>;
      for (const event of streamEvents) channel.onmessage?.(event);
      return undefined;
    }
    return undefined;
  },
}));

mock.module('@tauri-apps/plugin-sql', () => ({ default: class {} }));

// Dynamic on purpose: `mock.module` above must register the Tauri fakes before this module loads.
const { TauriHttpClient } = await import('./tauri');

function reset(): void {
  calls.length = 0;
  streamEvents = [];
  streamFailure = null;
  fetchResponse = { status: 200, url: 'https://api.test/final', text: '{"ok":true}' };
}

const client = new TauriHttpClient();

describe('TauriHttpClient over the Rust client', () => {
  it('buffers a non-streaming call through net_fetch', async () => {
    reset();
    const response = await client.fetch('https://api.test/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [] }),
    });

    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(response.url).toBe('https://api.test/final');
    expect(response.body).toBeNull();
    expect(await response.json()).toEqual({ ok: true });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe('net_fetch');
    expect(calls[0]!.args.url).toBe('https://api.test/v1/chat/completions');
    expect(calls[0]!.args.method).toBe('POST');
    expect(calls[0]!.args.headers).toEqual({
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json',
    });
    expect(typeof calls[0]!.args.id).toBe('string');
  });

  it('streams a body that asks for a stream and reports the provider status', async () => {
    reset();
    streamEvents = [
      { event: 'head', status: 200, url: 'https://api.test/stream' },
      { event: 'chunk', data: 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' },
      { event: 'chunk', data: 'data: [DONE]\n\n' },
      { event: 'done' },
    ];
    const response = await client.fetch('https://api.test/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-key' },
      body: JSON.stringify({ model: 'm', messages: [], stream: true }),
    });

    expect(calls[0]!.command).toBe('net_stream');
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(response.url).toBe('https://api.test/stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(text + decoder.decode()).toContain('"content":"Hi"');
  });

  it('hands a 4xx stream body to text() instead of dropping it', async () => {
    reset();
    streamEvents = [
      { event: 'head', status: 400, url: 'https://api.test/v1/chat/completions' },
      { event: 'chunk', data: '{"error":{"message":"quota exceeded"}}' },
      { event: 'done' },
    ];
    const response = await client.fetch('https://api.test/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', messages: [], stream: true }),
    });

    expect(response.ok).toBe(false);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('quota exceeded');
  });

  it('rejects when the Rust request fails before the response head', async () => {
    reset();
    streamFailure = 'only https requests are allowed';
    await expect(
      client.fetch('https://api.test/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'm', messages: [], stream: true }),
      }),
    ).rejects.toThrow('only https requests are allowed');
  });
});

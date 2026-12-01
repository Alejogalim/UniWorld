import { describe, expect, it } from 'bun:test';
import type { HttpClient, HttpRequestInit, HttpResponseLike } from '../ports';
import { CommandCodeClient } from './commandcode';
import { ProviderError } from './transport';

function response(payload: unknown, status = 200): HttpResponseLike {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => payload,
  };
}

function sse(events: string[]): HttpResponseLike {
  const text = `${events.map((event) => `data: ${event}\n\n`).join('')}data: [DONE]\n\n`;
  return {
    ok: true,
    status: 200,
    text: async () => text,
    json: async () => ({}),
    body: new Response(text).body,
  };
}

class FakeHttp implements HttpClient {
  readonly calls: { url: string; init?: HttpRequestInit }[] = [];

  constructor(private readonly handler: (call: number) => HttpResponseLike) {}

  async fetch(url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.calls.push({ url, init });
    return this.handler(this.calls.length - 1);
  }
}

function client(http: HttpClient) {
  return new CommandCodeClient({ http, apiKey: 'cc-key' });
}

describe('CommandCodeClient', () => {
  it('posts to the OpenAI-compatible endpoint with the bearer key and the ZDR header', async () => {
    const http = new FakeHttp(() =>
      response({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    await client(http).chat([{ role: 'user', content: 'hi' }], { maxTokens: 20 });

    const call = http.calls[0]!;
    expect(call.url).toBe('https://api.commandcode.ai/provider/v1/chat/completions');
    expect(call.init?.headers?.Authorization).toBe('Bearer cc-key');
    expect(call.init?.headers?.['x-cmd-zdr']).toBe('1');
    const body = JSON.parse(call.init?.body ?? '{}') as { max_tokens?: number; model?: string };
    expect(body.max_tokens).toBe(20);
    expect(body.model).toBe('deepseek/deepseek-v4.1-flash');
  });

  it('streams tokens, usage and the finish reason', async () => {
    const http = new FakeHttp(() =>
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }),
        JSON.stringify({ choices: [{ delta: { content: 'lo' } }] }),
        JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
        }),
      ]),
    );
    const tokens: string[] = [];
    let finish: { finishReason: string | null } | null = null;
    let promptTokens = 0;
    const reply = await client(http).stream([{ role: 'user', content: 'hi' }], {
      maxTokens: 20,
      onToken: (token) => tokens.push(token),
      onFinish: (value) => {
        finish = value;
      },
      onUsage: (usage) => {
        promptTokens = usage.promptTokens ?? 0;
      },
    });

    expect(reply).toBe('Hello');
    expect(tokens.join('')).toBe('Hello');
    expect(finish!.finishReason).toBe('stop');
    expect(promptTokens).toBe(12);
    const body = JSON.parse(http.calls[0]!.init?.body ?? '{}') as {
      stream?: boolean;
      stream_options?: { include_usage?: boolean };
    };
    expect(body.stream).toBe(true);
    expect(body.stream_options?.include_usage).toBe(true);
  });

  it('raises a mid-stream error frame instead of returning a silent empty reply', async () => {
    const http = new FakeHttp(() =>
      sse([JSON.stringify({ error: { message: 'quota exceeded' } })]),
    );
    await expect(
      client(http).stream([{ role: 'user', content: 'hi' }], { onToken: () => undefined }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('turns reasoning off with the gateway\'s own reasoning_effort value', async () => {
    const http = new FakeHttp(() =>
      response({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    await client(http).chat([{ role: 'user', content: 'hi' }], { reasoning: 'off' });

    const body = JSON.parse(http.calls[0]!.init?.body ?? '{}') as {
      reasoning_effort?: string;
      reasoning?: unknown;
    };
    expect(body.reasoning_effort).toBe('off');
    // OpenRouter's object dialect is ignored by this gateway: never send it.
    expect(body.reasoning).toBeUndefined();
  });

  it('sends a requested level as reasoning_effort', async () => {
    const http = new FakeHttp(() =>
      response({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    await client(http).chat([{ role: 'user', content: 'hi' }], { reasoning: 'low' });

    const body = JSON.parse(http.calls[0]!.init?.body ?? '{}') as { reasoning_effort?: string };
    expect(body.reasoning_effort).toBe('low');
  });

  it('drops reasoning_effort when a model cannot stop thinking', async () => {
    const http = new FakeHttp((index) =>
      index === 0
        ? response(
            {
              error: {
                type: 'invalid_request_error',
                code: 'unsupported_value',
                message: 'Model does not support reasoning_effort "off".',
                param: 'reasoning_effort',
              },
            },
            400,
          )
        : response({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    const reply = await client(http).chat([{ role: 'user', content: 'hi' }], {
      reasoning: 'off',
      maxTokens: 20,
    });

    expect(reply).toBe('ok');
    expect(http.calls).toHaveLength(2);
    const retried = JSON.parse(http.calls[1]!.init?.body ?? '{}') as { reasoning_effort?: unknown };
    expect(retried.reasoning_effort).toBeUndefined();
  });

  it('tries the next model in the fallback chain when an upstream is down', async () => {
    const http = new FakeHttp((index) =>
      index === 0
        ? response({ error: 'upstream unavailable' }, 503)
        : response({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    const reply = await client(http).chat([{ role: 'user', content: 'hi' }], {
      model: 'deepseek/deepseek-v4.1-flash',
      models: ['deepseek/deepseek-v4-flash', 'tencent/hy4-flash'],
    });

    expect(reply).toBe('ok');
    expect(http.calls).toHaveLength(2);
    const retried = JSON.parse(http.calls[1]!.init?.body ?? '{}') as { model?: string };
    expect(retried.model).toBe('deepseek/deepseek-v4-flash');
  });

  it('does not fall back on a client error the next model would repeat', async () => {
    const http = new FakeHttp(() => response({ error: 'bad request' }, 400));
    const attempt = client(http).chat([{ role: 'user', content: 'hi' }], {
      model: 'deepseek/deepseek-v4.1-flash',
      models: ['deepseek/deepseek-v4-flash'],
    });

    await expect(attempt).rejects.toBeInstanceOf(ProviderError);
    expect(http.calls).toHaveLength(1);
  });

  it('retries a JSON call without response_format when the model rejects it', async () => {
    const http = new FakeHttp((index) =>
      index === 0
        ? response({ error: 'response_format unsupported' }, 400)
        : response({ choices: [{ message: { content: '{"ok":true}' } }] }),
    );
    const reply = await client(http).chat([{ role: 'user', content: 'hi' }], { json: true });
    expect(reply).toBe('{"ok":true}');
    expect(http.calls).toHaveLength(2);
    const second = JSON.parse(http.calls[1]!.init?.body ?? '{}') as { response_format?: unknown };
    expect(second.response_format).toBeUndefined();
  });
});

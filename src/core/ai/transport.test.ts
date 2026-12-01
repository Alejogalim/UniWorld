import { describe, expect, it } from 'bun:test';
import type { HttpResponseLike } from '../ports';
import { ProviderError, consumeSse, extractContent, looksTruncated, parseRetryAfter, withRetry, withTimeoutSignal } from './transport';

function response(text: string): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  };
}

const sse = [
  'data: {"choices":[{"delta":{"content":"Hello"}}]}',
  '',
  'data: {"choices":[{"delta":{"content":" Ana"}}]}',
  '',
  'data: [DONE]',
  '',
].join('\n');

describe('extractContent', () => {
  it('surfaces a truncation finish reason and keeps reasoning out of content', () => {
    const result = extractContent({
      choices: [
        {
          finish_reason: 'length',
          message: { content: '', reasoning_content: 'We need to think about this...' },
        },
      ],
    });
    expect(result.content).toBe('');
    expect(result.finishReason).toBe('length');
    expect(result.reasoning).toContain('think');
    expect(looksTruncated(result.content, result.finishReason)).toBe(true);
  });

  it('treats an empty reply as truncated even without a finish reason', () => {
    const result = extractContent({ choices: [{ message: { content: '' } }] });
    expect(looksTruncated(result.content, result.finishReason)).toBe(true);
  });

  it('does not flag a normal answer as truncated', () => {
    const result = extractContent({
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    });
    expect(looksTruncated(result.content, result.finishReason)).toBe(false);
  });
});

describe('consumeSse', () => {
  it('parses a full SSE payload when the adapter has no stream body', async () => {
    const tokens: string[] = [];
    const full = await consumeSse(response(sse), (token) => tokens.push(token));
    expect(full).toBe('Hello Ana');
    expect(tokens.join('')).toBe('Hello Ana');
  });

  it('falls back to a regular JSON completion', async () => {
    const tokens: string[] = [];
    const full = await consumeSse(
      response('{"choices":[{"message":{"content":"Hi"}}]}'),
      (token) => tokens.push(token),
    );
    expect(full).toBe('Hi');
    expect(tokens).toEqual(['Hi']);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and caps at 30s', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter('120')).toBe(30_000);
  });

  it('reads an HTTP-date relative to now', () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    expect(parseRetryAfter('Wed, 25 Nov 2026 12:00:03 GMT', now)).toBe(3000);
  });

  it('returns 0 for missing or garbage values', () => {
    expect(parseRetryAfter(null)).toBe(0);
    expect(parseRetryAfter('soon')).toBe(0);
  });
});

describe('withRetry', () => {
  const sleep = (ms: number) => ({ ms });
  const options = { sleep: sleep as unknown as (ms: number) => Promise<void>, attempts: 3 };

  it('retries a 429 and honours retry-after over the backoff base', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const result = await withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new ProviderError('rate limited', 429, '7');
        return 'ok';
      },
      {
        ...options,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([7000]);
  });

  it('does not retry a 401', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new ProviderError('bad key', 401);
        },
        options,
      ),
    ).rejects.toThrow('bad key');
    expect(calls).toBe(1);
  });

  it('does not retry once the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Search stopped.'));
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new ProviderError('overloaded', 503);
        },
        { ...options, signal: controller.signal },
      ),
    ).rejects.toThrow('Search stopped.');
    expect(calls).toBe(1);
  });

  it('backs off exponentially: 1s then 2s', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    await withRetry(
      async () => {
        calls++;
        if (calls <= 2) throw new ProviderError('down', 503);
        return 'ok';
      },
      {
        ...options,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      },
    );
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('throws after exhausting attempts', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new ProviderError('still down', 503);
        },
        options,
      ),
    ).rejects.toThrow('still down');
    expect(calls).toBe(3);
  });
});

describe('withTimeoutSignal', () => {
  /** Runs `body` with `AbortSignal.any` removed, as on the app's older webview. */
  async function withoutAnySignal(body: () => Promise<void>): Promise<void> {
    const original = AbortSignal.any;
    (AbortSignal as { any?: unknown }).any = undefined;
    try {
      await body();
    } finally {
      (AbortSignal as { any?: unknown }).any = original;
    }
  }

  it('forwards the caller abort when AbortSignal.any is unavailable', async () => {
    await withoutAnySignal(async () => {
      const caller = new AbortController();
      const combined = withTimeoutSignal(caller.signal, 60_000);
      expect(combined.aborted).toBe(false);
      caller.abort(new Error('stopped'));
      expect(combined.aborted).toBe(true);
      expect((combined.reason as Error).message).toBe('stopped');
    });
  });

  it('still caps the call when AbortSignal.any is unavailable', async () => {
    await withoutAnySignal(async () => {
      const combined = withTimeoutSignal(new AbortController().signal, 5);
      await Bun.sleep(30);
      expect(combined.aborted).toBe(true);
    });
  });
});

describe('consumeSse guard rails (plan 43)', () => {
  function streamResponse(body: ReadableStream<Uint8Array>): HttpResponseLike {
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({}),
      body,
    };
  }

  it('raises an in-stream error frame instead of returning a silent reply', async () => {
    const text = 'data: {"error":{"message":"quota exceeded"}}\n\n';
    const response = streamResponse(new Response(text).body!);
    const seen: string[] = [];
    await expect(consumeSse(response, (token) => seen.push(token))).rejects.toBeInstanceOf(
      ProviderError,
    );
    expect(seen).toEqual([]);
  });

  it('fails an idle stream instead of hanging', async () => {
    const response = streamResponse(
      new ReadableStream<Uint8Array>({
        start() {
          // never enqueues and never closes: the watchdog must win.
        },
      }),
    );
    const started = performance.now();
    await expect(
      consumeSse(response, () => undefined, { idleTimeoutMs: 20 }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reports usage from a usage-only chunk', async () => {
    const text =
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":1}}\n\n';
    const usage: number[] = [];
    const reply = await consumeSse(streamResponse(new Response(text).body!), () => undefined, {
      onUsage: (value) => usage.push(value.promptTokens ?? 0),
    });
    expect(reply).toBe('Hi');
    expect(usage).toEqual([9]);
  });
});

import { describe, expect, it } from 'bun:test';
import { CitationIndex, validateStringFact } from '../grounding/citationValidator';
import type { HttpClient, HttpResponseLike } from '../ports';
import { OpenRouterClient } from './openrouter';

const TUM = 'https://www.tum.de/en/study/tuition';
/** The model's own sentence: it must never become the evidence for itself. */
const MODEL_PROSE = 'There are no tuition fees for all students';

function response(payload: unknown, status = 200): HttpResponseLike {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => payload,
  };
}

function client(http: HttpClient): OpenRouterClient {
  return new OpenRouterClient({ http, apiKey: 'test-key' });
}

function quoteCheck(hits: { url: string; title: string; text: string }[]) {
  const index = CitationIndex.fromHits(hits);
  return validateStringFact(
    { value: 'Free', sourceUrl: TUM, quote: MODEL_PROSE },
    index,
    { kind: 'tuition', officialDomains: ['tum.de'] },
  );
}

describe('OpenRouter search hits and self-grounding', () => {
  it('never turns the model reply into quotable text (start_index slice)', async () => {
    const http: HttpClient = {
      fetch: async () =>
        response({
          choices: [
            {
              message: {
                content: MODEL_PROSE,
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: {
                      url: TUM,
                      title: 'TUM tuition',
                      // Character offsets into the model's reply, not into the page.
                      start_index: 0,
                      end_index: MODEL_PROSE.length,
                    },
                  },
                ],
              },
            },
          ],
        }),
    };

    const hits = await client(http).search(['TUM tuition fees']);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.url).toBe(TUM);
    expect(hits[0]!.title).toBe('TUM tuition');
    expect(hits[0]!.text).toBe('');

    const fact = quoteCheck(hits);
    expect(fact.value).toBeNull();
    expect(fact.sourceUrl).toBeNull();
    expect(fact.quote).toBeNull();
  });

  it('never turns the model reply into quotable text (markdown fallback)', async () => {
    const markdown = `Here is a link: [TUM tuition](${TUM}). ${MODEL_PROSE}.`;
    const http: HttpClient = {
      fetch: async (_url, init) => {
        const body = JSON.parse(init?.body ?? '{}') as { plugins?: unknown[] };
        if (Array.isArray(body.plugins)) {
          return response({ error: 'unsupported' }, 400);
        }
        return {
          ok: false,
          status: 500,
          text: async () => markdown,
          json: async () => ({}),
        };
      },
    };

    const hits = await client(http).search(['TUM tuition fees']);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.url).toBe(TUM);
    expect(hits[0]!.title).toBe('TUM tuition');
    expect(hits[0]!.text).toBe('');

    const fact = quoteCheck(hits);
    expect(fact.value).toBeNull();
  });

  it('keeps the search engine snippet quotable (it is the engine’s page text)', async () => {
    const snippet = 'There are no tuition fees for all students.';
    const http: HttpClient = {
      fetch: async () =>
        response({
          choices: [
            {
              message: {
                content: 'Search complete.',
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: { url: TUM, title: 'TUM tuition', content: snippet },
                  },
                ],
              },
            },
          ],
        }),
    };

    const hits = await client(http).search(['TUM tuition fees']);
    expect(hits[0]!.text).toBe(snippet);

    const fact = quoteCheck(hits);
    expect(fact.value).toBe('Free');
    expect(fact.sourceUrl).toBe(TUM);
    expect(fact.sourceKind).toBe('official');
  });
});

describe('OpenRouter search request (F9)', () => {
  it('sends allowed domains as bare hostnames under the web plugin’s include_domains key', async () => {
    const bodies: Record<string, unknown>[] = [];
    const http: HttpClient = {
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return response({
          choices: [
            {
              message: {
                content: 'Search complete.',
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: { url: TUM, title: 'TUM tuition', content: 'No tuition fees.' },
                  },
                ],
              },
            },
          ],
        });
      },
    };

    const hits = await client(http).search(['TUM tuition fees'], { allowedDomains: ['tum.de'] });
    expect(hits).toHaveLength(1);
    // One request: the plugin accepted the filter, so no server-tool fallback.
    expect(bodies).toHaveLength(1);
    const plugin = (bodies[0]!.plugins as Record<string, unknown>[])[0]!;
    expect(plugin.include_domains).toEqual(['tum.de']);
    // `allowed_domains` is the server tool's key: the plugin ignores it.
    expect(plugin.allowed_domains).toBeUndefined();
  });
});

describe('OpenRouter chat request (plan 43 speed)', () => {
  it('routes by latency, denies data collection, turns reasoning off and caches the system prefix', async () => {
    const bodies: Record<string, unknown>[] = [];
    const http: HttpClient = {
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return response({
          choices: [{ message: { content: 'Hi.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 3 },
        });
      },
    };

    let finish: string | null = 'unset';
    await client(http).chat(
      [
        { role: 'system', content: 'stable prefix' },
        { role: 'user', content: 'hello' },
      ],
      {
        model: 'anthropic/claude-haiku-5.5',
        models: ['deepseek/deepseek-v4.1-flash'],
        reasoning: 'off',
        sessionId: 42,
        cacheSystem: true,
        onFinish: (value) => {
          finish = value.finishReason;
        },
      },
    );

    const body = bodies[0]!;
    expect(body.provider).toEqual({ data_collection: 'deny', sort: 'latency' });
    expect(body.reasoning).toEqual({ effort: 'none' });
    expect(body.session_id).toBe('42');
    expect(body.models).toEqual(['deepseek/deepseek-v4.1-flash']);
    const messages = body.messages as { role: string; content: unknown }[];
    expect(messages[0]!.content).toEqual([
      { type: 'text', text: 'stable prefix', cache_control: { type: 'ephemeral' } },
    ]);
    // The history stays plain so the cached prefix is not disturbed.
    expect(messages[1]!.content).toBe('hello');
    expect(finish as string | null).toBe('stop');
  });

  it('asks for the JSON Schema and steps down to json_object when the model rejects it', async () => {
    const bodies: Record<string, unknown>[] = [];
    const http: HttpClient = {
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return bodies.length === 1
          ? response({ error: 'structured output unsupported' }, 400)
          : response({ choices: [{ message: { content: '{"ok":true}' } }] });
      },
    };

    const reply = await client(http).chat([{ role: 'user', content: 'hi' }], {
      json: true,
      jsonSchema: { name: 'career_ideas', schema: { type: 'object' } },
    });

    expect(reply).toBe('{"ok":true}');
    expect(bodies).toHaveLength(2);
    const first = bodies[0]! as {
      response_format?: { type?: string };
      provider?: { require_parameters?: boolean };
    };
    expect(first.response_format?.type).toBe('json_schema');
    expect(first.provider?.require_parameters).toBe(true);
    const second = bodies[1]! as {
      response_format?: { type?: string };
      provider?: { require_parameters?: boolean };
    };
    expect(second.response_format?.type).toBe('json_object');
    expect(second.provider?.require_parameters).toBeUndefined();
  });
});

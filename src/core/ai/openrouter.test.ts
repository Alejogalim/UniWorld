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

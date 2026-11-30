import { describe, expect, it } from 'bun:test';
import type { Profile, Provider } from '../contracts';
import { StaticProfile, StaticSettings, silentLogger } from '../adapters/env';
import { InMemoryDetailCache } from '../adapters/memory';
import { FIXTURE_RECORDS } from '../grounding/fixtures';
import { RorStore } from '../grounding/rorStore';
import { createRegistryFromRecords } from '../adapters/bunRegistry';
import type { HttpClient, HttpResponseLike } from '../ports';
import { loadDetail, officialDomains } from './detail';

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'en',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

const ROR_ID = 'https://ror.org/000000001'; // University of Barcelona fixture
const ror = new RorStore(createRegistryFromRecords(FIXTURE_RECORDS));

function response(payload: unknown): HttpResponseLike {
  const text = JSON.stringify(payload);
  return { ok: true, status: 200, text: async () => text, json: async () => payload };
}

const emptyDetailJson = {
  overview: { value: null, sourceUrl: null, quote: null },
  languages: { value: null, sourceUrl: null, quote: null },
  tuition: { value: null, sourceUrl: null, quote: null },
  scholarships: { value: null, sourceUrl: null, quote: null },
  deadlines: { value: null, sourceUrl: null, quote: null },
  nextDeadline: { value: null, sourceUrl: null, quote: null },
  exams: { value: null, sourceUrl: null, quote: null },
  requirements: { value: null, sourceUrl: null, quote: null },
  applyUrl: { value: null, sourceUrl: null, quote: null },
};

function deps(http: HttpClient, details = new InMemoryDetailCache()) {
  return {
    http,
    secrets: {
      get: async (provider: Provider) => (provider === 'openrouter' ? 'test-key' : null),
    },
    settings: new StaticSettings('test-model', 'openrouter'),
    profile: new StaticProfile(profile),
    details,
    logger: silentLogger,
    now: () => new Date('2026-11-21T12:00:00.000Z'),
  };
}

describe('officialDomains (F9)', () => {
  it('reduces a record that mixes bare domains with a full website URL', () => {
    expect(
      officialDomains({
        domains: ['TUM.DE', 'www.tum.de', 'cs.ox.ac.uk'],
        website: 'https://www.tum.de/en/study/',
      }),
    ).toEqual(['tum.de', 'cs.ox.ac.uk']);
  });

  it('strips schemes, paths, ports and duplicate www hostnames', () => {
    expect(
      officialDomains({
        domains: ['tum.de/admissions', 'https://WWW.TUM.DE:443/'],
        website: 'www.tum.de',
      }),
    ).toEqual(['tum.de']);
  });
});

describe('loadDetail cancellation', () => {
  it('does nothing at all when the signal is already aborted', async () => {
    const details = new InMemoryDetailCache();
    let calls = 0;
    const http: HttpClient = {
      fetch: async () => {
        calls++;
        return response(emptyDetailJson);
      },
    };
    const controller = new AbortController();
    controller.abort(new Error('left the page'));

    await expect(
      loadDetail(deps(http, details), ror, ROR_ID, 'BSc Law', { signal: controller.signal }),
    ).rejects.toThrow('left the page');
    expect(calls).toBe(0);
    expect(await details.get(ROR_ID, 'BSc Law')).toBeNull();
  });

  it('stops the page-fetch loop as soon as the signal aborts (OpenCode path)', async () => {
    const details = new InMemoryDetailCache();
    const controller = new AbortController();
    let calls = 0;
    const http: HttpClient = {
      fetch: async () => {
        calls++;
        controller.abort(new Error('left the page'));
        throw new Error('aborted');
      },
    };
    const opencodeDeps = {
      ...deps(http, details),
      secrets: { get: async (provider: Provider) => (provider === 'opencode' ? 'oc-key' : null) },
      settings: new StaticSettings(null, 'opencode'),
    };

    await expect(
      loadDetail(opencodeDeps, ror, ROR_ID, 'BSc Law', { signal: controller.signal }),
    ).rejects.toThrow();
    // Without signal threading the seed loop would keep trying every seed and guessed path.
    expect(calls).toBe(1);
    expect(await details.get(ROR_ID, 'BSc Law')).toBeNull();
  });

  it('never caches a detail whose load was aborted after the model replied', async () => {
    const details = new InMemoryDetailCache();
    const controller = new AbortController();
    let chatCalls = 0;
    const http: HttpClient = {
      fetch: async (_url, init) => {
        const body = JSON.parse(init?.body ?? '{}') as { plugins?: unknown[] };
        if (Array.isArray(body.plugins)) {
          return response({
            choices: [
              {
                message: {
                  content: 'Search complete.',
                  annotations: [
                    {
                      type: 'url_citation',
                      url_citation: {
                        url: 'https://www.ub.edu/admissions',
                        title: 'Admissions',
                        content: 'Applications close on 15 July 2027.',
                      },
                    },
                  ],
                },
              },
            ],
          });
        }
        if (init?.method !== 'POST') {
          // Page enrichment uses GET: fail it so the run keeps the search snippet
          // and reaches the model chat, where the abort below happens.
          return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
        }
        // The student leaves while the model is answering: the reply still lands,
        // but the run is cancelled and must not become the cached answer.
        chatCalls++;
        controller.abort(new Error('left the page'));
        return response({ choices: [{ message: { content: JSON.stringify(emptyDetailJson) } }] });
      },
    };

    await expect(
      loadDetail(deps(http, details), ror, ROR_ID, 'BSc Law', { signal: controller.signal }),
    ).rejects.toThrow('left the page');
    expect(chatCalls).toBe(1);
    expect(await details.get(ROR_ID, 'BSc Law')).toBeNull();
  });
});

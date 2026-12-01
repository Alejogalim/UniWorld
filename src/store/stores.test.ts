import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { PAGE_CACHE_TTL_MS } from '../core/config';
import { fetchUniversityPages } from '../core/finder/webFetch';
import { FIXTURE_RECORDS } from '../core/grounding/fixtures';
import { SOURCE_CACHE_TTL_MS } from '../core/sources/cache';

/** Keep the real module's other exports (Channel and friends): only `invoke` is faked. */
const tauri = await import('@tauri-apps/api/core');

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

/** Every command the stores sent, in order, and how each one answers. */
const calls: { command: string; args: Args }[] = [];
let handlers: Record<string, Handler> = {};

mock.module('@tauri-apps/api/core', () => ({
  ...tauri,
  invoke: async (command: string, args: Args = {}): Promise<unknown> => {
    calls.push({ command, args });
    const handler = handlers[command];
    if (!handler) throw new Error(`unexpected command ${command}`);
    return handler(args);
  },
}));

const { TauriCounselorStore } = await import('./counselor');
const { TauriPageCache } = await import('./pageCache');
const { pruneCaches } = await import('./prune');

function careerRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    title: 'Software engineer',
    summary: 'Build products.',
    why_you: 'You like solving problems.',
    degree_keywords_json: '["Computer Science"]',
    fit_breakdown_json: '{"passions":90,"strengths":80,"goals":70,"earning":60}',
    saved: 0,
    kind: 'fit',
    next_steps_json: '["Talk to a developer"]',
    field_of_study: 'Computer Science',
    overall: 88,
    facts_json: null,
    batch: 1,
    reaction: null,
    reaction_why: null,
    ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  handlers = {};
});

describe('TauriCounselorStore', () => {
  it('persists sessions, messages, weights and careers', async () => {
    const weights = { passions: 9, strengths: 8, goals: 7, earning: 6 };
    handlers = {
      db_counselor_session_create: (args) => {
        expect(args.provider).toBe('openrouter');
        expect(args.weightsJson).toBe(null);
        expect(typeof args.startedAt).toBe('string');
        return 7;
      },
      db_counselor_session_get: () => ({
        id: 7,
        provider: 'openrouter',
        weights_json: JSON.stringify(weights),
      }),
      db_counselor_session_weights: (args) => {
        expect(args).toEqual({ id: 7, weightsJson: JSON.stringify(weights) });
        return null;
      },
      db_counselor_message_add: (args) => {
        expect(args.sessionId).toBe(7);
        expect(args.role).toBe('user');
        expect(args.content).toBe('Hello');
        return null;
      },
      db_counselor_messages: () => [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi Ana' },
      ],
      db_career_add: (args) => {
        expect(args.sessionId).toBe(7);
        expect(args.ideas).toEqual([
          {
            title: 'Software engineer',
            summary: 'Build products.',
            whyYou: 'You like solving problems.',
            degreeKeywordsJson: '["Computer Science"]',
            fitBreakdownJson: '{"passions":90,"strengths":80,"goals":70,"earning":60}',
            kind: 'fit',
            nextStepsJson: '["Talk to a developer"]',
            fieldOfStudy: 'Computer Science',
            overall: 88,
            factsJson: null,
            batch: 1,
          },
        ]);
        return [11];
      },
      db_career_list: () => [careerRow({ saved: 1, reaction: 'not_for_me', reaction_why: 'too much maths' })],
      db_career_saved: () => [careerRow({ saved: 1 })],
      db_career_set_saved: (args) => {
        expect(args).toEqual({ id: 11, saved: true });
        return null;
      },
      db_career_set_reaction: (args) => {
        expect(args).toEqual({ id: 11, reaction: 'not_for_me', why: 'too much maths' });
        return null;
      },
    };
    const store = new TauriCounselorStore();

    const sessionId = await store.createSession('openrouter');
    expect(sessionId).toBe(7);
    expect((await store.getSession(sessionId))?.provider).toBe('openrouter');

    await store.setWeights(sessionId, weights);
    expect((await store.getSession(sessionId))?.weights?.earning).toBe(6);

    await store.addMessage(sessionId, { role: 'user', content: 'Hello' });
    expect(await store.listMessages(sessionId)).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi Ana' },
    ]);

    const saved = await store.saveCareerIdeas(sessionId, [
      {
        title: 'Software engineer',
        summary: 'Build products.',
        whyYou: 'You like solving problems.',
        kind: 'fit',
        facts: null,
        nextSteps: ['Talk to a developer'],
        fieldOfStudy: 'Computer Science',
        degreeKeywords: ['Computer Science'],
        fitBreakdown: { passions: 90, strengths: 80, goals: 70, earning: 60 },
        overall: 88,
        batch: 1,
      },
    ]);
    // The ids come back from Rust in the same order as the ideas.
    expect(saved[0]?.id).toBe('11');
    expect(saved[0]?.saved).toBe(false);

    await store.setCareerSaved(saved[0]!.id, true);
    await store.setCareerReaction(saved[0]!.id, {
      careerId: saved[0]!.id,
      reaction: 'not_for_me',
      why: 'too much maths',
    });

    const careers = await store.listCareerIdeas(sessionId);
    expect(careers[0]?.saved).toBe(true);
    expect(careers[0]?.kind).toBe('fit');
    expect(careers[0]?.nextSteps).toEqual(['Talk to a developer']);
    expect(careers[0]?.fieldOfStudy).toBe('Computer Science');
    expect(careers[0]?.overall).toBe(88);
    expect(careers[0]?.batch).toBe(1);
    expect(careers[0]?.degreeKeywords).toEqual(['Computer Science']);
    expect(careers[0]?.reaction?.why).toBe('too much maths');

    expect(await store.listCareerReactions(sessionId)).toEqual([
      { careerId: '11', reaction: 'not_for_me', why: 'too much maths' },
    ]);
    // A reaction that is not one of the two known values reads as no reaction.
    handlers.db_career_list = () => [careerRow({ reaction: 'meh' })];
    expect(await store.listCareerReactions(sessionId)).toEqual([]);

    const savedAcrossSessions = await store.listSavedCareers();
    expect(savedAcrossSessions).toHaveLength(1);
    expect(savedAcrossSessions[0]?.title).toBe('Software engineer');
  });

  it('clears a reaction with nulls on both columns', async () => {
    handlers = {
      db_career_set_reaction: (args) => {
        expect(args).toEqual({ id: 11, reaction: null, why: null });
        return null;
      },
    };
    await new TauriCounselorStore().setCareerReaction('11', null);
  });
});

describe('pruneCaches', () => {
  it('sends the TTL cutoffs as ISO strings and lets the failure through', async () => {
    const now = new Date('2026-11-25T12:00:00.000Z');
    handlers = { db_prune_caches: () => null };
    await pruneCaches(now);
    expect(calls).toEqual([
      {
        command: 'db_prune_caches',
        args: {
          pageCutoff: new Date(now.getTime() - PAGE_CACHE_TTL_MS).toISOString(),
          sourceCutoff: new Date(now.getTime() - SOURCE_CACHE_TTL_MS).toISOString(),
        },
      },
    ]);

    handlers.db_prune_caches = () => {
      throw new Error('locked');
    };
    await expect(pruneCaches(now)).rejects.toThrow('locked');
  });
});

describe('TauriPageCache', () => {
  /** The two page commands over a map, shaped exactly as `store.rs` returns rows. */
  function pageHandlers() {
    interface Row {
      url: string;
      title: string | null;
      text: string;
      html: string | null;
      fetched_at: string;
    }
    interface Payload {
      url: string;
      title: string | null;
      text: string;
      html: string | null;
      fetchedAt: string;
    }
    const rows = new Map<string, Row>();
    handlers.db_page_cache_put = (args) => {
      const row = args.row as Payload;
      rows.set(row.url, {
        url: row.url,
        title: row.title,
        text: row.text,
        html: row.html,
        fetched_at: row.fetchedAt,
      });
      return null;
    };
    handlers.db_page_cache_get = (args) => rows.get(String(args.url)) ?? null;
    return rows;
  }

  it('stores and reads text, title, html and fetchedAt', async () => {
    const rows = pageHandlers();
    const cache = new TauriPageCache();
    await cache.put('https://www.ub.edu/', {
      url: 'https://www.ub.edu/',
      title: 'UB',
      text: 'Hello world',
      html: '<html>Hello world</html>',
      fetchedAt: '2026-11-25T00:00:00.000Z',
    });
    const found = await cache.get('https://www.ub.edu/');
    expect(found?.text).toBe('Hello world');
    expect(found?.title).toBe('UB');
    expect(found?.fetchedAt).toBe('2026-11-25T00:00:00.000Z');
    // The fetcher only serves a cached page when it has the HTML (anchors): a
    // NULL html column made every repeat visit a guaranteed network call (F1).
    expect(found?.html).toBe('<html>Hello world</html>');
    expect(rows.get('https://www.ub.edu/')?.html).toBe('<html>Hello world</html>');
    expect(await cache.get('https://nothing.example')).toBeNull();
  });

  it('serves a cached page to the next fetch: no second network call (F1)', async () => {
    pageHandlers();
    const cache = new TauriPageCache();
    const record = FIXTURE_RECORDS[0]!; // University of Barcelona
    const requests: string[] = [];
    const home = `<html><head><title>UB</title></head><body>
<p>The University of Barcelona is a public university located in Barcelona, Spain.</p>
<a href="/admissions">Admissions</a>
</body></html>`;
    const http = {
      async fetch(url: string) {
        requests.push(url);
        const body = url === 'https://www.ub.edu/' ? home : '';
        return {
          ok: body !== '',
          status: body ? 200 : 404,
          text: async () => body,
          json: async () => ({}),
        };
      },
    };
    // One page is enough to prove the cache serves: the homepage visit itself.
    const first = await fetchUniversityPages(http, record, 'Law', undefined, 1, { pageCache: cache });
    expect(first.map((hit) => hit.url)).toEqual(['https://www.ub.edu/']);
    const networkCalls = requests.length;
    expect(networkCalls).toBeGreaterThan(0);

    const second = await fetchUniversityPages(http, record, 'Law', undefined, 1, { pageCache: cache });
    // The same URL is served from the page cache: no second GET for it. (Probe
    // seeds like welcome.<domain> are 404s and are not cached, so they may retry.)
    const refetched = requests.slice(networkCalls).filter((url) => url === 'https://www.ub.edu/');
    expect(refetched).toEqual([]);
    expect(second.map((hit) => hit.url)).toEqual(first.map((hit) => hit.url));
  });
});

describe('profile store after the nationalities migration', () => {
  // The migration moved a legacy citizenship_country into nationalities_json; the store must
  // load that row as a list and no longer look for the old column.
  const row = {
    name: 'Ana',
    primary_lang: 'es',
    ui_lang: 'es',
    residence_country: 'CO',
    program: 'IB',
    grades_json: null,
    nationalities_json: '["CO"]',
    residence_years: 15,
    diploma_json: '{"kind":"NATIONAL","country":"CO"}',
    language_tests_json: null,
    intake_year: 2027,
    prior_degree: 0,
    university_years_completed: null,
    budget_json: null,
    counselor_facts_json: null,
    weights_json: null,
  };

  it('loads the migrated row as nationalities, diploma and intake year', async () => {
    handlers = {
      db_profile_load: () => ({ row, languages: [{ lang_code: 'es', level: 'native' }] }),
    };
    const { useProfile } = await import('./profile');
    await useProfile.getState().load();
    const profile = useProfile.getState().profile;
    expect(profile?.nationalities).toEqual(['CO']);
    expect(profile?.diploma).toEqual({ kind: 'NATIONAL', country: 'CO' });
    expect(profile?.intakeYear).toBe(2027);
    expect(profile?.languages).toEqual([{ lang: 'es', level: 'native' }]);
    expect(profile).not.toHaveProperty('citizenship');
  });

  it('writes the row and its languages in one command', async () => {
    let payload: Record<string, unknown> | null = null;
    handlers = {
      db_profile_save: (args) => {
        payload = args.input as Record<string, unknown>;
        return null;
      },
    };
    const { useProfile } = await import('./profile');
    await useProfile.getState().save({
      name: 'Ana',
      primaryLang: 'es',
      uiLang: 'es',
      languages: [
        { lang: 'es', level: 'native' },
        { lang: 'es', level: 'C1' },
      ],
      program: 'IB',
      priorDegree: false,
      counselorFacts: { subjects: [] },
    } as never);
    const input = payload as unknown as Record<string, unknown>;
    expect(input.name).toBe('Ana');
    expect(input.uiLang).toBe('es');
    expect(input.priorDegree).toBe(0);
    // A repeated language code collapses to one row, as the primary key requires.
    expect(input.languages).toEqual([{ langCode: 'es', level: 'C1' }]);
    expect(typeof input.counselorFactsJson).toBe('string');
    expect(typeof input.now).toBe('string');
  });
});

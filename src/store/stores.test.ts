import { Database } from 'bun:sqlite';
import { describe, expect, it, mock } from 'bun:test';
import { BunSqlClient } from '../core/adapters/bunSql';
import { fetchUniversityPages } from '../core/finder/webFetch';
import { FIXTURE_RECORDS } from '../core/grounding/fixtures';
import { SqlCounselorStore } from './counselor';
import { SqlPageCache } from './pageCache';
import { pruneCaches } from './prune';

const DDL = `
CREATE TABLE counselor_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  provider TEXT NOT NULL,
  weights_json TEXT,
  status TEXT NOT NULL,
  notes_json TEXT
);
CREATE TABLE counselor_message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE career_path (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  why_you TEXT NOT NULL,
  degree_keywords_json TEXT NOT NULL,
  fit_breakdown_json TEXT NOT NULL,
  saved INTEGER NOT NULL DEFAULT 0,
  kind TEXT,
  next_steps_json TEXT,
  field_of_study TEXT,
  overall INTEGER,
  facts_json TEXT,
  batch INTEGER NOT NULL DEFAULT 0,
  reaction TEXT,
  reaction_why TEXT
);
CREATE TABLE source_cache (
  key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  query_hash TEXT NOT NULL,
  rows_json TEXT NOT NULL,
  total INTEGER NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE TABLE page_cache (
  url TEXT PRIMARY KEY,
  title TEXT,
  text TEXT NOT NULL,
  html TEXT,
  fetched_at TEXT NOT NULL
);
`;

function client(): BunSqlClient {
  const db = new Database(':memory:');
  db.run(DDL);
  return new BunSqlClient(db);
}

describe('SqlCounselorStore', () => {
  it('persists sessions, messages, weights and careers', async () => {
    const store = new SqlCounselorStore(client());
    const sessionId = await store.createSession('openrouter');
    expect(sessionId).toBeGreaterThan(0);
    expect((await store.getSession(sessionId))?.provider).toBe('openrouter');

    await store.addMessage(sessionId, { role: 'user', content: 'Hello' });
    await store.addMessage(sessionId, { role: 'assistant', content: 'Hi Ana' });
    expect(await store.listMessages(sessionId)).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi Ana' },
    ]);

    await store.setWeights(sessionId, { passions: 9, strengths: 8, goals: 7, earning: 6 });
    expect((await store.getSession(sessionId))?.weights?.earning).toBe(6);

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
    expect(saved[0]?.id).toBeTruthy();
    expect(saved[0]?.saved).toBe(false);

    await store.setCareerSaved(saved[0]!.id, true);
    const careers = await store.listCareerIdeas(sessionId);
    expect(careers[0]?.saved).toBe(true);
    expect(careers[0]?.kind).toBe('fit');
    expect(careers[0]?.nextSteps).toEqual(['Talk to a developer']);
    expect(careers[0]?.fieldOfStudy).toBe('Computer Science');
    expect(careers[0]?.overall).toBe(88);
    expect(careers[0]?.batch).toBe(1);
    expect(careers[0]?.degreeKeywords).toEqual(['Computer Science']);

    await store.setCareerReaction(saved[0]!.id, { careerId: saved[0]!.id, reaction: 'not_for_me', why: 'too much maths' });
    expect(await store.listCareerReactions(sessionId)).toEqual([
      { careerId: saved[0]!.id, reaction: 'not_for_me', why: 'too much maths' },
    ]);
    expect((await store.listCareerIdeas(sessionId))[0]?.reaction?.why).toBe('too much maths');
    await store.setCareerReaction(saved[0]!.id, null);
    expect(await store.listCareerReactions(sessionId)).toEqual([]);

    const savedAcrossSessions = await store.listSavedCareers();
    expect(savedAcrossSessions).toHaveLength(1);
    expect(savedAcrossSessions[0]?.title).toBe('Software engineer');
  });
});

describe('pruneCaches', () => {
  it('deletes expired cache rows and keeps fresh ones and user data', async () => {
    const sql = client();
    const now = new Date('2026-11-25T12:00:00.000Z');
    const iso = (daysAgo: number) =>
      new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

    await sql.execute('INSERT INTO page_cache (url, title, text, fetched_at) VALUES (?, ?, ?, ?)', [
      'https://www.ub.edu/old',
      'Old page',
      'old text',
      iso(10),
    ]);
    await sql.execute('INSERT INTO page_cache (url, title, text, fetched_at) VALUES (?, ?, ?, ?)', [
      'https://www.ub.edu/fresh',
      'Fresh page',
      'fresh text',
      iso(1),
    ]);
    await sql.execute(
      'INSERT INTO source_cache (key, source, query_hash, rows_json, total, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['bachelorsportal:old', 'bachelorsportal', 'old', '[]', 0, iso(10)],
    );
    await sql.execute(
      'INSERT INTO source_cache (key, source, query_hash, rows_json, total, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['bachelorsportal:fresh', 'bachelorsportal', 'fresh', '[]', 0, iso(1)],
    );
    await sql.execute(
      'INSERT INTO career_path (session_id, title, summary, why_you, degree_keywords_json, fit_breakdown_json) VALUES (?, ?, ?, ?, ?, ?)',
      [1, 'Old career', 's', 'w', '[]', '{}'],
    );

    await pruneCaches(sql, now);

    const pages = await sql.query<{ url: string }>('SELECT url FROM page_cache');
    expect(pages.map((row) => row.url)).toEqual(['https://www.ub.edu/fresh']);
    const listings = await sql.query<{ key: string }>('SELECT key FROM source_cache');
    expect(listings.map((row) => row.key)).toEqual(['bachelorsportal:fresh']);
    const careers = await sql.query('SELECT title FROM career_path');
    expect(careers).toHaveLength(1);
  });
});

describe('SqlPageCache', () => {
  it('stores and reads text, title, html and fetchedAt', async () => {
    const sql = client();
    const cache = new SqlPageCache(sql);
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
    const rows = await sql.query<{ html: string | null }>('SELECT html FROM page_cache');
    expect(rows[0]!.html).toBe('<html>Hello world</html>');
  });

  it('serves a cached page to the next fetch: no second network call (F1)', async () => {
    const sql = client();
    const cache = new SqlPageCache(sql);
    const record = FIXTURE_RECORDS[0]!; // University of Barcelona
    const calls: string[] = [];
    const home = `<html><head><title>UB</title></head><body>
<p>The University of Barcelona is a public university located in Barcelona, Spain.</p>
<a href="/admissions">Admissions</a>
</body></html>`;
    const http = {
      async fetch(url: string) {
        calls.push(url);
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
    const networkCalls = calls.length;
    expect(networkCalls).toBeGreaterThan(0);

    const second = await fetchUniversityPages(http, record, 'Law', undefined, 1, { pageCache: cache });
    // The same URL is served from the page cache: no second GET for it. (Probe
    // seeds like welcome.<domain> are 404s and are not cached, so they may retry.)
    const refetched = calls.slice(networkCalls).filter((url) => url === 'https://www.ub.edu/');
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
  const bridge = {
    execute: async () => undefined,
    select: async (sql: string) => (sql.includes('FROM profile WHERE') ? [row] : [{ lang_code: 'es', level: 'native' }]),
  };
  mock.module('@/db/client', () => ({ getDb: async () => bridge }));

  it('loads the migrated row as nationalities, diploma and intake year', async () => {
    const { useProfile } = await import('./profile');
    await useProfile.getState().load();
    const profile = useProfile.getState().profile;
    expect(profile?.nationalities).toEqual(['CO']);
    expect(profile?.diploma).toEqual({ kind: 'NATIONAL', country: 'CO' });
    expect(profile?.intakeYear).toBe(2027);
    expect(profile).not.toHaveProperty('citizenship');
  });
});

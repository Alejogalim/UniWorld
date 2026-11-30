import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import type { Profile, SearchInput, UniDetail, UniResult } from '../core/contracts';
import { BunSqlClient } from '../core/adapters/bunSql';
import { fetchUniversityPages } from '../core/finder/webFetch';
import { FIXTURE_RECORDS } from '../core/grounding/fixtures';
import { SqlCounselorStore } from './counselor';
import { SqlDetailCache } from './detailCache';
import { SqlSearchCache, profileKey } from './search';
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
CREATE TABLE uni_search (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  careers_json TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  results_json TEXT NOT NULL,
  rejected_count INTEGER NOT NULL
);
CREATE TABLE uni_detail_cache (
  ror_id TEXT NOT NULL,
  program_key TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (ror_id, program_key)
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

const input: SearchInput = {
  careers: ['Computer Science', 'Data Science'],
  scope: { kind: 'countries' as const, codes: ['ES'] },
  filters: {
    tuitionFreeOnly: true,
    spokenLanguagesOnly: true,
    includeNeedToLearn: false,
  },
};

const result: UniResult = {
  rorId: 'https://ror.org/000000001',
  name: 'University of Barcelona',
  countryCode: 'ES',
  program: 'BSc Computer Science',
  overview: {
    value: 'A public university',
    sourceUrl: 'https://www.ub.edu/about',
    quote: 'The University of Barcelona is a public university',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  languages: {
    value: ['English'],
    sourceUrl: 'https://www.ub.edu/programs',
    quote: 'The language of instruction is English',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  tuition: {
    value: 'Free',
    sourceUrl: 'https://www.ub.edu/fees',
    quote: 'There are no tuition fees for all students',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  fit: { career: 0.8, admission: 'Unknown', language: 1, cost: 1, overall: 0.9 },
  whyFits: 'Taught in English (your C1) · tuition-free',
  sourceCount: 3,
};

const detail: UniDetail = {
  rorId: result.rorId,
  program: result.program,
  overview: result.overview,
  languages: result.languages,
  tuition: result.tuition,
  scholarships: {
    value: null,
    sourceUrl: null,
    quote: null,
    sourceKind: 'third_party',
    checkedAt: '2026-11-21',
  },
  deadlines: {
    value: '15 July 2027',
    sourceUrl: 'https://www.ub.edu/deadlines',
    quote: 'Applications close on 15 July 2027',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  nextDeadline: {
    value: '15 July 2027',
    sourceUrl: 'https://www.ub.edu/deadlines',
    quote: 'Applications close on 15 July 2027',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  exams: {
    value: ['IELTS 6.5'],
    sourceUrl: 'https://www.ub.edu/deadlines',
    quote: 'Students need IELTS 6.5',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  requirements: {
    value: 'IB 36',
    sourceUrl: 'https://www.ub.edu/deadlines',
    quote: 'an IB diploma with 36 points',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  applyUrl: {
    value: 'https://www.ub.edu/apply',
    sourceUrl: 'https://www.ub.edu/apply',
    quote: 'Apply online through the university portal',
    sourceKind: 'official',
    checkedAt: '2026-11-21',
  },
  checkedAt: '2026-11-21',
};

describe('SqlSearchCache', () => {
  it('stores and retrieves a search by canonical input', async () => {
    const cache = new SqlSearchCache(client());
    expect(await cache.get(input)).toBeNull();
    await cache.put(input, {
      results: [result],
      rejectedCount: 2,
      createdAt: '2026-11-21T00:00:00.000Z',
    });

    const shuffled = { ...input, careers: [...input.careers].reverse() };
    const found = await cache.get(shuffled);
    expect(found?.results).toHaveLength(1);
    expect(found?.results[0]?.name).toBe('University of Barcelona');
    expect(found?.rejectedCount).toBe(2);
  });

  it('does not match a different filter set', async () => {
    const cache = new SqlSearchCache(client());
    await cache.put(input, { results: [result], rejectedCount: 0, createdAt: 'x' });
    const other = { ...input, filters: { ...input.filters, tuitionFreeOnly: false } };
    expect(await cache.get(other)).toBeNull();
  });

  it('keeps one row per key when putting twice', async () => {
    const sql = client();
    const cache = new SqlSearchCache(sql);
    await cache.put(input, { results: [result], rejectedCount: 0, createdAt: 'first' });
    await cache.put(input, { results: [result], rejectedCount: 1, createdAt: 'second' });
    const rows = await sql.query<{ created_at: string; rejected_count: number }>(
      'SELECT created_at, rejected_count FROM uni_search',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.created_at).toBe('second');
    expect(rows[0]!.rejected_count).toBe(1);
  });
});

describe('SqlSearchCache profile key (F7)', () => {
  const ana: Profile = {
    name: 'Ana',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [
      { lang: 'en', level: 'C1' },
      { lang: 'de', level: 'B1' },
    ],
    program: 'IB',
    grades: { ib: { predictedTotal: 36 } },
    citizenship: 'ES',
    residence: 'ES',
  };
  const ben: Profile = { ...ana, name: 'Ben', grades: { ib: { predictedTotal: 30 } } };

  it('does not serve results written for another profile', async () => {
    const sql = client();
    let current: Profile | null = ana;
    const cache = new SqlSearchCache(sql, { get: async () => current });
    await cache.put(input, { results: [result], rejectedCount: 0, createdAt: 'x' });
    expect((await cache.get(input))?.results[0]?.name).toBe('University of Barcelona');

    current = ben;
    expect(await cache.get(input)).toBeNull();

    // Same fields in a different order are the same profile.
    current = { ...ana, languages: [...ana.languages].reverse() };
    expect((await cache.get(input))?.results[0]?.name).toBe('University of Barcelona');
  });

  it('hashes only the fields the finder ranks with, canonically', () => {
    expect(profileKey(ana)).toBe(profileKey({ ...ana }));
    expect(profileKey(null)).toBe('none');
    expect(profileKey(ana)).not.toBe(profileKey(ben));
    expect(profileKey({ ...ana, primaryLang: 'de' })).not.toBe(profileKey(ana));
    expect(profileKey({ ...ana, citizenship: 'DE' })).not.toBe(profileKey(ana));
    expect(profileKey({ ...ana, residence: 'DE' })).not.toBe(profileKey(ana));
    expect(profileKey({ ...ana, program: 'AP' })).not.toBe(profileKey(ana));
    expect(profileKey({ ...ana, grades: { ib: { predictedTotal: 40 } } })).not.toBe(profileKey(ana));
  });
});

describe('SqlDetailCache', () => {
  it('upserts and reads a detail', async () => {
    const cache = new SqlDetailCache(client());
    expect(await cache.get(detail.rorId, detail.program)).toBeNull();
    await cache.put(detail);
    const found = await cache.get(detail.rorId, '  BSc Computer Science ');
    expect(found?.detail.tuition.value).toBe('Free');
    expect(found?.checkedAt).toBe('2026-11-21');

    const updated = { ...detail, checkedAt: '2026-12-01' };
    await cache.put(updated);
    expect((await cache.get(detail.rorId, detail.program))?.checkedAt).toBe('2026-12-01');
  });
});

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
      'INSERT INTO uni_search (careers_json, scope_json, filters_json, created_at, results_json, rejected_count) VALUES (?, ?, ?, ?, ?, ?)',
      ['[]', '{}', '{}', iso(40), '[]', 0],
    );
    await sql.execute(
      'INSERT INTO uni_search (careers_json, scope_json, filters_json, created_at, results_json, rejected_count) VALUES (?, ?, ?, ?, ?, ?)',
      ['[]', '{}', '{}', iso(2), '[]', 0],
    );
    await sql.execute(
      'INSERT INTO uni_detail_cache (ror_id, program_key, detail_json, checked_at) VALUES (?, ?, ?, ?)',
      ['https://ror.org/1', 'bsc', '{}', iso(45)],
    );
    await sql.execute(
      'INSERT INTO uni_detail_cache (ror_id, program_key, detail_json, checked_at) VALUES (?, ?, ?, ?)',
      ['https://ror.org/2', 'bsc', '{}', iso(5)],
    );
    await sql.execute(
      'INSERT INTO career_path (session_id, title, summary, why_you, degree_keywords_json, fit_breakdown_json) VALUES (?, ?, ?, ?, ?, ?)',
      [1, 'Old career', 's', 'w', '[]', '{}'],
    );

    await pruneCaches(sql, now);

    const pages = await sql.query<{ url: string }>('SELECT url FROM page_cache');
    expect(pages.map((row) => row.url)).toEqual(['https://www.ub.edu/fresh']);
    const searches = await sql.query<{ created_at: string }>(
      'SELECT created_at FROM uni_search ORDER BY created_at DESC',
    );
    expect(searches).toHaveLength(1);
    expect(searches[0]!.created_at).toBe(iso(2));
    const details = await sql.query<{ ror_id: string }>('SELECT ror_id FROM uni_detail_cache');
    expect(details.map((row) => row.ror_id)).toEqual(['https://ror.org/2']);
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

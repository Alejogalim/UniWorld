import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import {
  DISCOVERUNI_CHUNK,
  DISCOVERUNI_COURSES_URL,
  DISCOVERUNI_MAX_ROWS,
  DISCOVERUNI_SEARCH_URL,
  createDiscoverUniAdapter,
  degreeFromUkName,
  discoveruniBody,
  discoveruniCourseUrl,
  mapDiscoverUniCourse,
} from './discoveruni';
import { MemorySourceCache } from './cache';
import courses from './fixtures/discoveruni-courses.json';
import search from './fixtures/discoveruni-search.json';
import { StubFetch, jsonResult } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['GB'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-11-30T10:00:00.000Z');

function adapter(cache = new MemorySourceCache()) {
  return createDiscoverUniAdapter({ cache, now: () => NOW });
}

function respond(call: { url: string; init?: { body?: string } }) {
  if (call.url === DISCOVERUNI_SEARCH_URL) return jsonResult(search);
  const body = JSON.parse(call.init?.body ?? '{}') as { courseIds?: string[] };
  const wanted = new Set(body.courseIds ?? []);
  return jsonResult(courses.filter((course) => wanted.has(course.courseId)));
}

describe('Discover Uni query', () => {
  it('sends the full-time on-campus search the site itself sends', () => {
    const body = discoveruniBody(query);
    expect(body.query).toBe('Computer Science');
    expect(body.modeFullTime).toBe(true);
    expect(body.modePartTime).toBe(false);
    expect(body.locOnCampus).toBe(true);
    expect(body.locDistanceLearning).toBe(false);
    expect(body.regionEngland && body.regionScotland && body.regionWales && body.regionNorthernIreland).toBe(true);
    expect(body.selectedInstitutions).toEqual([]);
  });

  it('links the site\'s own course page', () => {
    expect(discoveruniCourseUrl('10007783/G400/Full-time')).toBe(
      'https://www.discoveruni.gov.uk/course-details/10007783/G400/Full-time/',
    );
  });
});

describe('Discover Uni row mapping', () => {
  it('maps a recorded course: award, subject, length and location', () => {
    const row = mapDiscoverUniCourse(courses[0], { fetchedAt: '2026-11-30' }) as ProgrammeRow;
    expect(row.source).toBe('discoveruni');
    expect(row.sourceKey).toBe('10007783/G400/Full-time');
    expect(row.sourceUrl).toBe(
      'https://www.discoveruni.gov.uk/course-details/10007783/G400/Full-time/',
    );
    expect(row.title).toBe('MA Computing Science');
    expect(row.degree).toBe('MA'); // Scottish undergraduate MA
    expect(row.university.name).toBe('University of Aberdeen');
    expect(row.countryCode).toBe('GB');
    expect(row.city).toBe('Old Aberdeen');
    expect(row.fields).toEqual(['Computer science']);
    expect(row.tuition).toBeUndefined();
    expect(row.durationMonths).toBe(48); // "4-year course"
    expect(row.languages).toEqual(['en']);
    expect(row.attendance).toBe('on_campus');
    expect(row.pace).toBe('full_time');
  });

  it('reads the award from the beginning of the course name', () => {
    expect(degreeFromUkName('BSc Computer Science')).toBe('B.Sc.');
    expect(degreeFromUkName('MEng Computing')).toBe('MEng');
    expect(degreeFromUkName('Computing Science')).toBeUndefined();
  });

  it('rejects a course without an id', () => {
    expect(mapDiscoverUniCourse({ ...courses[0], courseId: '' }, { fetchedAt: 'x' })).toBeNull();
  });
});

describe('Discover Uni adapter', () => {
  it('searches once, then fetches details in one chunk and streams the rows', async () => {
    const fetch = new StubFetch((call) => respond(call));
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(fetch.calls.length).toBe(2);
    expect(fetch.calls[0].url).toBe(DISCOVERUNI_SEARCH_URL);
    expect(fetch.calls[1].url).toBe(DISCOVERUNI_COURSES_URL);
    expect(result.rows.length).toBe(search.length);
    expect(result.total).toBe(search.length);
    expect(result.truncated).toBe(false);
    expect(rows.length).toBe(search.length);
  });

  it('chunks details in 20s and never exceeds the row cap', async () => {
    const many = Array.from({ length: 45 }, (_, index) => ({
      courseId: `1000000${String(index).padStart(2, '0')}/G400/Full-time`,
      institution: 'Test University',
    }));
    const detailCalls: string[][] = [];
    const fetch = new StubFetch((call) => {
      if (call.url === DISCOVERUNI_SEARCH_URL) return jsonResult(many);
      const body = JSON.parse(call.init?.body ?? '{}') as { courseIds?: string[] };
      detailCalls.push(body.courseIds ?? []);
      return jsonResult(
        (body.courseIds ?? []).map((courseId) => ({
          courseId,
          name: 'BSc Computer Science',
          institution: 'Test University',
          subjects: [{ en: 'Computer science' }],
          length: '3-year course',
          mode: { en: 'Full-time' },
          location: ['Testville'],
        })),
      );
    });
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(detailCalls.map((ids) => ids.length)).toEqual([20, 20, 5]);
    expect(detailCalls[0][0]).toBe(many[0].courseId);
    expect(result.rows.length).toBe(45);
    expect(result.total).toBe(45);
    expect(result.rows.length).toBeLessThanOrEqual(DISCOVERUNI_MAX_ROWS);
    expect(DISCOVERUNI_CHUNK).toBe(20);
  });

  it('serves the second call from cache with no network traffic', async () => {
    const cache = new MemorySourceCache();
    const start = adapter(cache);
    await start.list(query, new StubFetch((call) => respond(call)));
    const second = new StubFetch(() => {
      throw new Error('cache miss');
    });
    const result = await start.list(query, second);
    expect(second.calls.length).toBe(0);
    expect(result.rows.length).toBe(search.length);
  });

  it('does not call the network for a scope outside the UK', async () => {
    const fetch = new StubFetch(() => {
      throw new Error('no call expected');
    });
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['IE'] } }, fetch);
    expect(fetch.calls.length).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it('fails loudly when the search is rejected', async () => {
    const fetch = new StubFetch(() => jsonResult({ detail: 'bad' }, '', 422));
    await expect(adapter().list(query, fetch)).rejects.toThrow('Discover Uni search failed (422)');
  });
});

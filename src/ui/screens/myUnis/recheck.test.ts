import { describe, expect, it } from 'bun:test';
import type { CheckedFact, CoreApi, ProgrammeDetail, ProgrammeRow } from '@/core/contracts';
import type { TrackedUni } from '@/store/tracked';
import { deadlineFactOf, nextDeadlineOf, recheckTracked } from './recheck';

const row: ProgrammeRow = {
  source: 'bachelorsportal',
  sourceKey: '123',
  sourceUrl: 'https://www.bachelorsportal.com/studies/123',
  title: 'BSc Physics',
  university: { name: 'Uni' },
  countryCode: 'DE',
  fields: ['Physics'],
  fetchedAt: '2026-11-01T00:00:00.000Z',
};

const uni = (overrides: Partial<TrackedUni> = {}): TrackedUni => ({
  id: 1,
  rorId: 'bachelorsportal:123',
  name: 'Uni',
  city: null,
  countryCode: 'DE',
  programName: 'BSc Physics',
  detailProgram: null,
  status: 'considering',
  deadline: null,
  deadlineFact: null,
  checkedAt: null,
  requiredExams: [],
  language: null,
  notes: '',
  addedAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  row,
  key: 'bachelorsportal:123',
  ...overrides,
});

const checked = (value: string | null, url: string | null = 'https://uni.example/admissions'): CheckedFact<string> => ({
  status: value && url ? 'verified' : 'not_published',
  value,
  source: value && url ? { url, quote: `Deadline: ${value}`, kind: 'official', checkedAt: '2026-11-25' } : null,
  officialUrl: url,
});

function detailOf(dates: CheckedFact<string>[], checkedAt = '2026-11-25'): ProgrammeDetail {
  return {
    key: 'https://uni.example/physics',
    title: 'BSc Physics',
    university: { name: 'Uni' },
    countryCode: 'DE',
    officialUrl: 'https://uni.example/physics',
    checkedAt,
    deadlines: dates.map((date, index) => ({ intake: `2027-${index}`, label: 'Apply', date })),
  } as unknown as ProgrammeDetail;
}

function coreOf(detail: ProgrammeDetail | Error, calls: string[] = []): CoreApi {
  return {
    finder: {
      search: async () => undefined,
      programme: async (programmeRow, _onEvent, opts) => {
        calls.push(`${programmeRow.sourceKey}|${opts?.refresh ?? false}`);
        if (detail instanceof Error) throw detail;
        return detail;
      },
    },
  } as unknown as CoreApi;
}

describe('nextDeadlineOf', () => {
  const today = new Date('2026-11-20T12:00:00.000Z');

  it('picks the earliest verified deadline still ahead', () => {
    const detail = detailOf([checked('15 March 2027'), checked('5 January 2027'), checked('1 January 2026')]);
    expect(nextDeadlineOf(detail, today)).toEqual({
      value: '5 January 2027',
      sourceUrl: 'https://uni.example/admissions',
      quote: 'Deadline: 5 January 2027',
    });
  });

  it('ignores dates that are not verified or have no source', () => {
    expect(nextDeadlineOf(detailOf([checked(null), checked('1 May 2027', null)]), today)).toBe(null);
  });
});

describe('recheckTracked', () => {
  it('re-opens the programme from its row and snapshots the next deadline', async () => {
    const calls: string[] = [];
    const result = await recheckTracked(uni(), coreOf(detailOf([checked('15 September 2027')]), calls));
    expect(calls).toEqual(['123|true']);
    expect(result).toEqual({
      status: 'ok',
      deadline: '2027-09-15',
      deadlineFact: {
        value: '15 September 2027',
        sourceUrl: 'https://uni.example/admissions',
        quote: 'Deadline: 15 September 2027',
      },
      checkedAt: '2026-11-25',
    });
  });

  it('keeps the checkedAt even when no deadline was found', async () => {
    const result = await recheckTracked(uni(), coreOf(detailOf([checked(null)], '2026-11-24')));
    expect(result).toEqual({ status: 'ok', deadline: null, deadlineFact: null, checkedAt: '2026-11-24' });
  });

  it('refuses a legacy row without a programme row', async () => {
    const result = await recheckTracked(uni({ row: null, key: null }), coreOf(detailOf([])));
    expect(result.status).toBe('error');
  });

  it('reports an error without throwing', async () => {
    const result = await recheckTracked(uni(), coreOf(new Error('offline')));
    expect(result).toEqual({ status: 'error', message: 'offline' });
  });
});

describe('deadlineFactOf', () => {
  it('snapshots only a fully sourced value', () => {
    expect(deadlineFactOf('2027', { sourceUrl: 'https://a', quote: 'q' })).toEqual({
      value: '2027',
      sourceUrl: 'https://a',
      quote: 'q',
    });
    expect(deadlineFactOf('2027', { sourceUrl: null, quote: 'q' })).toBe(null);
    expect(deadlineFactOf('2027', { sourceUrl: 'https://a', quote: null })).toBe(null);
    expect(deadlineFactOf(null, { sourceUrl: 'https://a', quote: 'q' })).toBe(null);
  });
});

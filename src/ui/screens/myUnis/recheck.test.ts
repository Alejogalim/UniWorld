import { describe, expect, it, mock } from 'bun:test';
import type { CoreApi, UniDetail } from '@/core/contracts';
import type { TrackedUni } from '@/store/tracked';

mock.module('@/ui/screens/finder/ResultRow', () => ({
  factValue: (fact: { value: unknown; sourceUrl: unknown }) =>
    fact.value !== null && fact.sourceUrl !== null ? fact.value : null,
}));

// Static import cannot work here: the mock above must be registered before recheck.ts binds factValue.
const { recheckTracked, deadlineFactOf } = await import('./recheck');

const uni = (overrides: Partial<TrackedUni> = {}): TrackedUni => ({
  id: 1,
  rorId: 'https://ror.org/00abc',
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
  ...overrides,
});

const fact = (value: string | null, sourceUrl: string | null, quote: string | null) => ({
  value,
  sourceUrl,
  quote,
  sourceKind: 'official' as const,
  checkedAt: '2026-11-25',
});

const detail = (nextDeadline: UniDetail['nextDeadline'], checkedAt = '2026-11-25'): UniDetail =>
  ({
    rorId: uni().rorId,
    program: 'BSc Physics',
    overview: fact('x', 'https://uni.example', 'quote'),
    languages: fact([], null, null),
    tuition: fact('', null, null),
    scholarships: fact('', null, null),
    nextDeadline,
    exams: fact([], null, null),
    requirements: fact('', null, null),
    applyUrl: fact('', null, null),
    checkedAt,
  }) as unknown as UniDetail;

function coreOf(detail: UniDetail | Error, calls: string[] = []): CoreApi {
  return {
    finder: {
      search: async () => undefined,
      detail: async (rorId, program, opts) => {
        calls.push(`${rorId}|${program}|${opts?.refresh ?? false}`);
        if (detail instanceof Error) throw detail;
        return detail;
      },
    },
  } as unknown as CoreApi;
}

describe('recheckTracked', () => {
  it('builds a fact snapshot from a sourced nextDeadline', async () => {
    const d = detail(fact('15 September 2027', 'https://uni.example/admissions', 'Deadline: 15 September 2027'));
    const result = await recheckTracked(uni(), coreOf(d));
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

  it('uses detailProgram when set, with refresh', async () => {
    const calls: string[] = [];
    await recheckTracked(
      uni({ detailProgram: 'MSc Physics', programName: 'Renamed' }),
      coreOf(detail(fact(null, null, null)), calls),
    );
    expect(calls).toEqual(['https://ror.org/00abc|MSc Physics|true']);
  });

  it('keeps the checkedAt even when no deadline was found', async () => {
    const result = await recheckTracked(uni(), coreOf(detail(fact(null, null, null), '2026-11-24')));
    expect(result).toEqual({ status: 'ok', deadline: null, deadlineFact: null, checkedAt: '2026-11-24' });
  });

  it('drops a value without a source URL or quote', async () => {
    const result = await recheckTracked(uni(), coreOf(detail(fact('Fall 2027', null, null))));
    expect(result.status === 'ok' && result.deadlineFact).toBe(null);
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

import { describe, expect, test } from 'bun:test';
import type { Profile } from '../core/contracts';
import { answerFieldFor, mergeProfileAnswers } from './programmeDetail';
import {
  PROGRAMME_DETAIL_TTL_MS,
  cacheIsFresh,
  fingerprintText,
  programmeKey,
  programmeRowKey,
} from '../core/detail/cache';
import type { ProgrammeRow } from '../core/contracts';

const PROFILE: Profile = {
  name: 'Ana',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'B2' }],
  program: 'IB',
};

const ROW: ProgrammeRow = {
  source: 'bachelorsportal',
  sourceKey: '42',
  sourceUrl: 'https://www.bachelorsportal.com/studies/42/x.html',
  title: 'Computer Science',
  university: { name: 'Example University' },
  countryCode: 'NL',
  fields: ['Computer Science'],
  fetchedAt: '2026-11-30T10:00:00.000Z',
};

describe('programme detail store', () => {
  test('answers are merged over the base profile only for fields that have one', () => {
    const merged = mergeProfileAnswers(PROFILE, {
      nationalities: ['CO', 'DE'],
      residenceYears: 4,
      priorDegree: false,
      intakeYear: 2027,
      diploma: { kind: 'IB', country: 'CO' },
    });
    expect(merged?.nationalities).toEqual(['CO', 'DE']);
    expect(merged?.residenceYears).toBe(4);
    expect(merged?.priorDegree).toBe(false);
    expect(merged?.intakeYear).toBe(2027);
    expect(merged?.diploma).toEqual({ kind: 'IB', country: 'CO' });
    expect(merged?.name).toBe('Ana');
    expect(mergeProfileAnswers(null, { intakeYear: 2027 })).toBeNull();
  });

  test('subjects answers are persisted with the grades object', () => {
    expect(answerFieldFor('subjects')).toBe('grades');
    expect(answerFieldFor('nationalities')).toBe('nationalities');
  });

  test('the cache key is the listing row until an official URL exists', () => {
    expect(programmeRowKey(ROW)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, null)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, 'https://www.example.edu/programme')).toBe(
      'https://www.example.edu/programme',
    );
  });

  test('page fingerprints are stable and the cache expires after a week', () => {
    expect(fingerprintText('abc')).toBe(fingerprintText('abc'));
    expect(fingerprintText('abc')).not.toBe(fingerprintText('abd'));
    const now = new Date('2026-11-30T12:00:00.000Z');
    const fresh = new Date(now.getTime() - PROGRAMME_DETAIL_TTL_MS + 60_000).toISOString();
    const stale = new Date(now.getTime() - PROGRAMME_DETAIL_TTL_MS - 60_000).toISOString();
    expect(cacheIsFresh(fresh, now)).toBe(true);
    expect(cacheIsFresh(stale, now)).toBe(false);
  });
});

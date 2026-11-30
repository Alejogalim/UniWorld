import { describe, expect, test } from 'bun:test';
import type { ProgrammeDetail } from '../core/contracts';
import type { SqlClient } from '../core/ports';
import {
  PROGRAMME_DETAIL_TTL_MS,
  cacheIsFresh,
  fingerprintText,
  programmeKey,
  programmeRowKey,
  sameFingerprints,
} from '../core/detail/cache';
import type { ProgrammeRow } from '../core/contracts';
import { SqlProgrammeDetailStore } from './programmeDetail';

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

const DETAIL = {
  key: 'https://www.example.edu/programme',
  title: 'Computer Science',
  university: { name: 'Example University' },
  countryCode: 'NL',
  officialUrl: 'https://www.example.edu/programme',
  checkedAt: '2026-11-30T12:00:00.000Z',
} as ProgrammeDetail;

class FakeSql implements SqlClient {
  rows = new Map<string, Record<string, unknown>>();
  lastInsert: unknown[] | null = null;

  async query<T>(_sql: string, params: unknown[] = []): Promise<T[]> {
    const row = this.rows.get(String(params[0]));
    return row ? ([row] as T[]) : [];
  }

  async execute(_sql: string, params: unknown[] = []): Promise<void> {
    this.lastInsert = params;
    this.rows.set(String(params[0]), {
      detail_json: params[2],
      fingerprints_json: params[3],
      checked_at: params[4],
    });
  }
}

describe('programme detail store', () => {
  test('the cache key is the listing row until an official URL exists', () => {
    expect(programmeRowKey(ROW)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, null)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, 'https://www.example.edu/programme')).toBe(
      'https://www.example.edu/programme',
    );
  });

  test('a detail round-trips through the SQL cache with its fingerprints', async () => {
    const sql = new FakeSql();
    const store = new SqlProgrammeDetailStore(sql);
    const fingerprints = [{ url: 'https://www.example.edu/programme', hash: fingerprintText('page') }];
    await store.put('bachelorsportal:42', { detail: DETAIL, fingerprints, checkedAt: DETAIL.checkedAt });
    const loaded = await store.get('bachelorsportal:42');
    expect(loaded?.detail).toEqual(DETAIL);
    expect(loaded?.checkedAt).toBe(DETAIL.checkedAt);
    expect(loaded && sameFingerprints(loaded.fingerprints, fingerprints)).toBe(true);
    expect(await store.get('missing')).toBeNull();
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

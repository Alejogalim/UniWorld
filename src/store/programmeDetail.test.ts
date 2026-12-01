import { describe, expect, mock, test } from 'bun:test';
import type { ProgrammeDetail } from '../core/contracts';
import {
  PROGRAMME_DETAIL_TTL_MS,
  cacheIsFresh,
  fingerprintText,
  programmeKey,
  programmeRowKey,
  sameFingerprints,
} from '../core/detail/cache';
import type { ProgrammeRow } from '../core/contracts';

type Args = Record<string, unknown>;
interface Row {
  row_key: string;
  key: string;
  detail_json: string;
  fingerprints_json: string;
  checked_at: string;
}
interface Payload {
  rowKey: string;
  key: string;
  detailJson: string;
  fingerprintsJson: string;
  checkedAt: string;
}

/** Rows the fake `db_programme_detail_*` commands serve, keyed by `row_key` as Rust keys them. */
const rows = new Map<string, Row>();
/** Keep the real module's other exports (Channel and friends): only `invoke` is faked. */
const tauri = await import('@tauri-apps/api/core');
mock.module('@tauri-apps/api/core', () => ({
  ...tauri,
  invoke: async (command: string, args: Args = {}): Promise<unknown> => {
    if (command === 'db_programme_detail_put') {
      const row = args.row as Payload;
      rows.set(row.rowKey, {
        row_key: row.rowKey,
        key: row.key,
        detail_json: row.detailJson,
        fingerprints_json: row.fingerprintsJson,
        checked_at: row.checkedAt,
      });
      return null;
    }
    if (command === 'db_programme_detail_get') {
      return rows.get(String(args.rowKey)) ?? null;
    }
    throw new Error(`unexpected command ${command}`);
  },
}));

const { TauriProgrammeDetailStore } = await import('./programmeDetail');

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

describe('programme detail store', () => {
  test('the cache key is the listing row until an official URL exists', () => {
    expect(programmeRowKey(ROW)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, null)).toBe('bachelorsportal:42');
    expect(programmeKey(ROW, 'https://www.example.edu/programme')).toBe(
      'https://www.example.edu/programme',
    );
  });

  test('a detail round-trips through the cache with its fingerprints', async () => {
    rows.clear();
    const store = new TauriProgrammeDetailStore();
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

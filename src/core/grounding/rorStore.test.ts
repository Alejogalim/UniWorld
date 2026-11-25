import { describe, expect, it } from 'bun:test';
import { splitByContinent } from '../../../scripts/build-ror';
import type { Continent } from '../contracts';
import { FIXTURE_RECORDS, record } from './fixtures';
import { RorStore } from './rorStore';

const FIRST_HALF = FIXTURE_RECORDS.slice(0, Math.ceil(FIXTURE_RECORDS.length / 2));
const SECOND_HALF = FIXTURE_RECORDS.slice(Math.ceil(FIXTURE_RECORDS.length / 2));

// Fixture records grouped into fake "continent" parts; a duplicate ror_id
// across parts must resolve first-wins, same as fromJson over the concat.
const SPLIT_PARTS = [
  { continent: 'europe', data: FIRST_HALF },
  { continent: 'asia', data: SECOND_HALF },
  { continent: 'other', data: [FIRST_HALF[0]!] },
];

function matchesOf(store: RorStore): string[] {
  return FIXTURE_RECORDS.map(
    (record) => store.byRorId(record.ror_id)?.name ?? `MISSING:${record.ror_id}`,
  );
}

describe('RorStore.fromParts', () => {
  it('builds the same index as fromJson over the concatenation', () => {
    const fromParts = RorStore.fromParts(SPLIT_PARTS);
    const fromJson = RorStore.fromJson([...FIRST_HALF, ...SECOND_HALF, FIRST_HALF[0]]);
    // fromParts dedupes the repeated record; fromJson keeps both in its list,
    // so compare the indexes (byRorId/match), not the raw record count.
    expect(fromParts.size).toBe(FIXTURE_RECORDS.length);
    expect(matchesOf(fromParts)).toEqual(matchesOf(fromJson));

    for (const fixture of FIXTURE_RECORDS) {
      expect(fromParts.findByName(fixture.name, fixture.country_code)?.ror_id).toBe(
        fromJson.findByName(fixture.name, fixture.country_code)?.ror_id,
      );
    }
  });

  it('rejects a part that is not an array', () => {
    expect(() => RorStore.fromParts([{ continent: 'europe', data: { nope: true } }])).toThrow();
  });
});

describe('splitByContinent', () => {
  it('buckets records by continent and covers every record', () => {
    const parts = splitByContinent([
      ...FIXTURE_RECORDS,
      record({ name: 'Mystery Institute', country_code: 'AQ', continent: null }),
      record({ name: 'Weird Academy', country_code: 'XX', continent: 'Atlantis' as Continent }),
    ]);
    const keys = parts.map((part) => part.continent);
    expect(new Set(keys)).toEqual(
      new Set(['europe', 'asia', 'northamerica', 'southamerica', 'africa', 'oceania', 'other']),
    );
    const total = parts.reduce((sum, part) => sum + part.records.length, 0);
    expect(total).toBe(FIXTURE_RECORDS.length + 2);
    // Unknown continents fall into 'other'.
    const other = parts.find((part) => part.continent === 'other');
    expect(other?.records.map((item) => item.name).sort()).toEqual([
      'Mystery Institute',
      'Weird Academy',
    ]);
  });
});

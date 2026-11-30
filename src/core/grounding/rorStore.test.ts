import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { splitByContinent } from '../../../scripts/build-ror';
import {
  createRegistryFromRecords,
  openBunRegistry,
  writeRegistryDb,
} from '../adapters/bunRegistry';
import type { Continent } from '../contracts';
import { FIXTURE_RECORDS, record } from './fixtures';
import { mergeRegistryParts } from './registryBuild';
import { RorStore } from './rorStore';

const FIRST_HALF = FIXTURE_RECORDS.slice(0, Math.ceil(FIXTURE_RECORDS.length / 2));
const SECOND_HALF = FIXTURE_RECORDS.slice(Math.ceil(FIXTURE_RECORDS.length / 2));

// Fixture records grouped into fake "continent" parts; a duplicate ror_id
// across parts must resolve first-wins, same as loading the concatenation.
const SPLIT_PARTS = [
  { continent: 'europe', data: FIRST_HALF },
  { continent: 'asia', data: SECOND_HALF },
  { continent: 'other', data: [FIRST_HALF[0]!] },
];

async function namesOf(store: RorStore): Promise<string[]> {
  const names: string[] = [];
  for (const fixture of FIXTURE_RECORDS) {
    names.push((await store.byRorId(fixture.ror_id))?.name ?? `MISSING:${fixture.ror_id}`);
  }
  return names;
}

describe('registry parts', () => {
  it('dedupes by ROR id first-wins, like the old concatenation load', async () => {
    const fromParts = new RorStore(createRegistryFromRecords(mergeRegistryParts(SPLIT_PARTS)));
    const fromJson = new RorStore(
      createRegistryFromRecords([...FIRST_HALF, ...SECOND_HALF, FIRST_HALF[0]!]),
    );
    expect(await fromParts.size()).toBe(FIXTURE_RECORDS.length);
    expect(await namesOf(fromParts)).toEqual(await namesOf(fromJson));

    for (const fixture of FIXTURE_RECORDS) {
      expect((await fromParts.findByName(fixture.name, fixture.country_code))?.ror_id).toBe(
        (await fromJson.findByName(fixture.name, fixture.country_code))?.ror_id,
      );
    }
  });

  it('rejects a part that is not an array', () => {
    expect(() => mergeRegistryParts([{ continent: 'europe', data: { nope: true } }])).toThrow();
  });

  it('reopens the written database with the same lookups', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'uniworld-registry-'));
    const file = path.join(dir, 'registry.sqlite');
    try {
      writeRegistryDb(FIXTURE_RECORDS, file);
      const opened = new RorStore(openBunRegistry(file));
      expect(await opened.size()).toBe(FIXTURE_RECORDS.length);
      expect(await namesOf(opened)).toEqual(FIXTURE_RECORDS.map((entry) => entry.name));
      const byDomain = await opened.match({ name: 'X', sourceUrls: ['https://www.ub.edu/study'] });
      expect(byDomain?.record.name).toBe('University of Barcelona');
      expect(byDomain?.reason).toBe('domain');
      const byTypo = await opened.match({ name: 'Univeristy of Bologna', country: 'IT' });
      expect(byTypo?.record.name).toBe('University of Bologna');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

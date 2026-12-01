/**
 * Bundled career facts (contract `CareerFacts`). The table under
 * data/careers/occupations.json is built by scripts/build-career-facts.ts from
 * O*NET 31.0, ESCO v1.2.1, their official crosswalk and BLS Employment
 * Projections. The table is 2.7 MB, so it is imported on demand with
 * `loadCareerTable()` and never statically: the entry, Finder, Counselor and
 * Settings chunks stay small. `CAREER_DATA` (the licences and attribution
 * strings the UI must show) comes from a tiny meta file written next to the
 * table at build time. Nothing here calls a model or the network.
 */
import type { CareerDataFile, CareerDataMeta } from './types';
import meta from '../../../data/careers/meta.json';
import { createCareerIndex, decodeOccupations, type CareerIndex } from './lookup';
import { LATAM_SYNONYMS } from './synonyms';

export type {
  CareerDataCounts,
  CareerDataFile,
  CareerDataMeta,
  CareerMatch,
  CareerRecord,
  CareerSource,
} from './types';
export { createCareerIndex, decodeOccupations } from './lookup';
export type { CareerIndex } from './lookup';
export { LATAM_SYNONYMS } from './synonyms';

/**
 * Licences, build stamp and counts for the About screen. This is the meta file,
 * not the table, so importing it costs a kilobyte.
 */
export const CAREER_DATA = meta as unknown as CareerDataMeta;

let table: Promise<CareerIndex> | null = null;

/**
 * The decoded occupation lookup, imported and indexed once per process. Every
 * caller awaits the same promise; a failed load is not cached, so the next
 * caller retries.
 */
export function loadCareerTable(): Promise<CareerIndex> {
  table ??= import('../../../data/careers/occupations.json')
    .then((module) => {
      // JSON import boundary: the shape is fixed by CareerDataFile and guarded
      // by src/core/careers/data.test.ts.
      const data = module.default as unknown as CareerDataFile;
      return createCareerIndex(decodeOccupations(data.occupations), LATAM_SYNONYMS);
    })
    .catch((error: unknown) => {
      table = null;
      throw error;
    });
  return table;
}

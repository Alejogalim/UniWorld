/**
 * Bundled career facts (contract `CareerFacts`). The table under
 * data/careers/occupations.json is built by scripts/build-career-facts.ts from
 * O*NET 31.0, ESCO v1.2.1, their official crosswalk and BLS Employment
 * Projections; `CAREER_DATA` carries the licences and attribution strings the
 * UI must show. Nothing here calls a model or the network.
 */
import type { CareerFacts, UiLang } from '../contracts';
import raw from '../../../data/careers/occupations.json';
import { createCareerIndex, decodeOccupations } from './lookup';
import { LATAM_SYNONYMS } from './synonyms';
import type { CareerDataFile, CareerMatch } from './types';

export type { CareerDataCounts, CareerDataFile, CareerMatch, CareerRecord, CareerSource } from './types';
export { createCareerIndex, decodeOccupations } from './lookup';
export { LATAM_SYNONYMS } from './synonyms';

// Boundary value from the build output: its shape is fixed by CareerDataFile
// and guarded by src/core/careers/data.test.ts.
const data = raw as unknown as CareerDataFile;

const index = createCareerIndex(decodeOccupations(data.occupations), LATAM_SYNONYMS);

export const CAREER_DATA: {
  builtAt: string;
  sources: CareerDataFile['sources'];
  counts: CareerDataFile['counts'];
} = {
  builtAt: data.builtAt,
  sources: data.sources,
  counts: data.counts,
};

/**
 * Ranked occupations for a free-text query, best first. Deterministic: exact
 * labels beat aliases, aliases beat token overlap, and ties break on BLS
 * employment and then the label. At most `limit` results (default 8).
 */
export function findOccupations(query: string, lang: UiLang, limit = 8): CareerMatch[] {
  return index.find(query, lang, limit);
}

/**
 * Facts for one occupation id returned by `findOccupations`. `lang` picks the
 * label (and the Spanish ESCO definition when present); it defaults to English.
 */
export function careerFacts(id: string, lang: UiLang = 'en'): CareerFacts {
  return index.facts(id, lang);
}

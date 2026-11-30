import type { Continent, Scope } from '../../../core/contracts';
import { normalizeText } from '../../../core/normalize';
import { COUNTRY_CODES, countryName } from '../../data/countries';

/**
 * Country codes named in the counselor's limits, in any of the three UI
 * languages ("me tengo que quedar en España", "stay in Spain"). Latin-script
 * names only; matched on word boundaries after Unicode normalization.
 */
export function countriesInLimits(limits: readonly string[], uiLang: string): string[] {
  if (limits.length === 0) return [];
  const text = ` ${normalizeText(limits.join(' '))} `;
  const hits: string[] = [];
  for (const code of COUNTRY_CODES) {
    for (const name of new Set([countryName(code, 'en'), countryName(code, uiLang)])) {
      const normalized = normalizeText(name);
      if (normalized.length < 4) continue;
      if (text.includes(` ${normalized} `)) {
        hits.push(code);
        break;
      }
    }
    if (hits.length >= 5) break;
  }
  return hits;
}


/** Words for each continent in the UI languages (normalized: accents removed, lower case). */
const CONTINENT_WORDS: Record<Continent, readonly string[]> = {
  Africa: ['africa', 'chau phi'],
  Asia: ['asia', 'chau a'],
  Europe: ['europe', 'europa', 'chau au'],
  'North America': ['north america', 'norteamerica', 'america del norte', 'chau my'],
  // Latin America is treated as South America: the Finder's scope has no LatAm region.
  'South America': [
    'south america',
    'sudamerica',
    'america del sur',
    'latinoamerica',
    'latin america',
    'america latina',
  ],
  Oceania: ['oceania', 'chau đai duong', 'chau dai duong'],
};

/** The continent named in the limits facts ("solo puedo estudiar en Europa"), or null. */
export function continentInLimits(limits: readonly string[]): Continent | null {
  if (limits.length === 0) return null;
  const text = ` ${normalizeText(limits.join(' '))} `;
  for (const [continent, words] of Object.entries(CONTINENT_WORDS) as [Continent, readonly string[]][]) {
    if (words.some((word) => text.includes(` ${word} `))) return continent;
  }
  return null;
}

/**
 * The Finder scope the student's stated limits imply: named countries first,
 * then a named continent, otherwise the scope they already chose.
 */
export function scopeFromLimits(limits: readonly string[], uiLang: string, current: Scope): Scope {
  if (current.kind !== 'global' || limits.length === 0) return current;
  const countries = countriesInLimits(limits, uiLang);
  if (countries.length > 0) return { kind: 'countries', codes: countries };
  const continent = continentInLimits(limits);
  return continent ? { kind: 'continent', continent } : current;
}

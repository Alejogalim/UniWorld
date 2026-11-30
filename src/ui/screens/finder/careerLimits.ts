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


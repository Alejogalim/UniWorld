/**
 * Country helpers for Bachelorsportal rows.
 *
 * The search API returns locations as display strings ("München, Germany") and never carries an
 * ISO code; the filter takes codes (`ci`). This table (ISO 3166-1 alpha-2, English name, continent,
 * common aliases) resolves both directions. It also backs the continent fallback when the API's
 * region facet cannot be used.
 */
import raw from '../../../data/sources/bp-countries.json';
import type { Continent } from '../contracts';
import { normalizeName } from './disciplines';

export interface BpCountry {
  code: string;
  name: string;
  continent: Continent;
  aliases: string[];
}

const file = raw as { countries: BpCountry[] };

export const BP_COUNTRIES: BpCountry[] = file.countries;

const byCode = new Map(BP_COUNTRIES.map((c) => [c.code.toUpperCase(), c]));
const byName = new Map<string, string>();
for (const country of BP_COUNTRIES) {
  byName.set(normalizeName(country.name), country.code);
  for (const alias of country.aliases) byName.set(normalizeName(alias), country.code);
}

export function countryByCode(code: string): BpCountry | undefined {
  return byCode.get(code.toUpperCase());
}

export function countryName(code: string): string | undefined {
  return countryByCode(code)?.name;
}

/** Resolves an English country name (or alias) to ISO 3166-1 alpha-2, or undefined. */
export function countryCodeFromName(name: string): string | undefined {
  return byName.get(normalizeName(name));
}

/**
 * Resolves the country of a Bachelorsportal location string. The API uses "<city>, <country>";
 * an online location has no country. The last comma-separated segment is the country.
 */
export function countryCodeFromLocation(location: string | undefined): string | undefined {
  if (!location) return undefined;
  const parts = location.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return undefined;
  return countryCodeFromName(parts[parts.length - 1]);
}

export function cityFromLocation(location: string | undefined): string | undefined {
  if (!location) return undefined;
  const parts = location.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts[0] : undefined;
}

/**
 * The API's `rg` (region) facet values for the six continents. Verified by clicking the site's
 * continent filter: the request body used `{"type":"rg","values":["1"]}` for Europe.
 */
export const CONTINENT_REGION_IDS: Record<Continent, string> = {
  Europe: '1',
  Asia: '9',
  Africa: '10',
  'North America': '11',
  Oceania: '12',
  'South America': '13',
};

export function regionIdForContinent(continent: Continent): string | undefined {
  return CONTINENT_REGION_IDS[continent];
}

/** Fallback when a continent has no region id: every ISO code we know on that continent. */
export function countryCodesForContinent(continent: Continent): string[] {
  return BP_COUNTRIES.filter((c) => c.continent === continent)
    .map((c) => c.code)
    .sort();
}

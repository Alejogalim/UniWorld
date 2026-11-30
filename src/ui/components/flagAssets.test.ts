/**
 * The flag disc is a per-country SVG file resolved by `Flag.tsx` from the
 * `country-flag-icons/3x2` package. Any country code the app can show must have a
 * file there, or the disc silently falls back to a grey blank — a visible bug, not a
 * missing decoration: these codes come straight from the registry and the source tables.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COUNTRY_CODES } from '../data/countries';
import { BP_COUNTRIES } from '../../core/sources/countries';

const FLAG_DIR = join(import.meta.dir, '../../../node_modules/country-flag-icons/3x2');
const DATA_DIR = join(import.meta.dir, '../../../data');

const flagCodes = new Set(
  readdirSync(FLAG_DIR)
    .filter((file) => file.endsWith('.svg'))
    .map((file) => file.slice(0, -'.svg'.length).toUpperCase()),
);

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(DATA_DIR, path), 'utf8')) as unknown;

/** Every ISO alpha-2 code in the shipped university rows (all six continents + the merged list). */
function universityCodes(): string[] {
  const merged = readJson('universities.json') as { country_code?: string }[];
  const perContinent = [
    'universities-europe.json',
    'universities-asia.json',
    'universities-africa.json',
    'universities-northamerica.json',
    'universities-oceania.json',
    'universities-southamerica.json',
  ].flatMap((file) => readJson(file) as { country_code?: string }[]);
  return [...merged, ...perContinent]
    .map((uni) => uni.country_code)
    .filter((code): code is string => typeof code === 'string' && code.length > 0);
}

describe('flag assets', () => {
  it('has a flag file for every country in the UI country list', () => {
    const missing = COUNTRY_CODES.filter((code) => !flagCodes.has(code));
    expect(missing).toEqual([]);
  });

  it('has a flag file for every country in the source table', () => {
    const missing = BP_COUNTRIES.map((country) => country.code.toUpperCase()).filter(
      (code) => !flagCodes.has(code),
    );
    expect(missing).toEqual([]);
  });

  it('has a flag file for every country a university row can show', () => {
    const missing = [...new Set(universityCodes())].filter((code) => !flagCodes.has(code.toUpperCase()));
    expect(missing).toEqual([]);
  });

  it('has a flag file for every country in the globe data and the continent table', () => {
    const geo = readJson('countries.geojson') as { features: { properties?: { ISO_A2?: string } }[] };
    const geoCodes = geo.features
      .map((feature) => feature.properties?.ISO_A2)
      .filter((code): code is string => typeof code === 'string' && code !== '-99');
    const continents = Object.keys(readJson('country-continent.json') as Record<string, unknown>);
    const missing = [...new Set([...geoCodes, ...continents])].filter(
      (code) => !flagCodes.has(code.toUpperCase()),
    );
    expect(missing).toEqual([]);
  });
});

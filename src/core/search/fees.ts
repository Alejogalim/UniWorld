/**
 * "Free for this student?" — computed from CountryRules for the student plus the row's own
 * tuition. A source label is never trusted on its own: Bachelorsportal localises tuition by the
 * visitor's IP, and a national register publishes the status it happens to describe.
 */
import type { CountryRulesResult, FeeStatus, Profile, ProgrammeRow } from '../contracts';
import { evaluateCountryRules } from '../rules/index';

export interface FeeInfo {
  feeStatus: FeeStatus | null;
  /** true = known zero for this student; false = known non-zero; null = not published. */
  free: boolean | null;
}

/** Per-search cache: the rules are pure and synchronous, but a country can repeat hundreds of times. */
export type RulesCache = Map<string, CountryRulesResult | null>;

function rulesFor(row: ProgrammeRow, profile: Profile, cache: RulesCache): CountryRulesResult | null {
  const country = row.countryCode?.trim().toUpperCase();
  if (!country) return null;
  if (cache.has(country)) return cache.get(country) ?? null;
  let rules: CountryRulesResult | null = null;
  try {
    rules = evaluateCountryRules(country, profile);
  } catch {
    rules = null;
  }
  cache.set(country, rules);
  return rules;
}

/**
 * The row's tuition is the most specific fact; when it is missing, the country's default fee for
 * this student's status is the honest fallback (Germany's €0 public tuition, for example).
 * Anything else stays unknown — never guessed free.
 */
export function feeInfoFor(
  row: ProgrammeRow,
  profile: Profile | null,
  cache: RulesCache,
): FeeInfo {
  if (!profile) return { feeStatus: null, free: row.tuition ? row.tuition.amount === 0 : null };
  const rules = rulesFor(row, profile, cache);
  const feeStatus = rules?.feeStatus.value ?? null;

  if (row.tuition) {
    return { feeStatus, free: row.tuition.amount === 0 };
  }
  const fallback = rules?.defaultFee.value ?? null;
  if (!fallback) return { feeStatus, free: null };
  return { feeStatus, free: fallback.amount === 0 };
}

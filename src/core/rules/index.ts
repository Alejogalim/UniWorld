/**
 * Country rules dispatcher (plan 44, W2.D). Pure and synchronous: the bundled
 * snapshot is already in memory, so a detail page gets verdicts in < 100 ms.
 * Add a country by importing its evaluator and extending the switch.
 */
import type { CountryRulesResult, Profile } from '../contracts';
import { evaluateGermany, type GermanyContext } from './de';

export type { GermanyContext } from './de';
export { GERMANY_DATA, evaluateGermany } from './de';

export interface CountryRulesContext extends GermanyContext {}

/**
 * Rules for one country, or `null` when this build has none yet (the UI then
 * hides the country-rules layer rather than guessing).
 */
export function evaluateCountryRules(
  country: string,
  profile: Profile,
  ctx: CountryRulesContext = {},
): CountryRulesResult | null {
  const code = country.trim().toUpperCase();
  if (code === 'DE' || code === 'DEU' || code === 'GERMANY' || code === 'DEUTSCHLAND') {
    return evaluateGermany(profile, ctx);
  }
  return null;
}

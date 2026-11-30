/**
 * Country rules dispatcher (plan 44, W2.D). Pure and synchronous: the bundled
 * snapshots are already in memory, so a detail page gets verdicts in < 100 ms.
 * Add a country by importing its evaluator and extending the switch.
 */
import type { CountryRulesResult, Profile } from '../contracts';
import { evaluateGermany, type GermanyContext } from './de';
import { evaluateSweden } from './se';
import { evaluateFinland } from './fi';
import { evaluateFrance } from './fr';

export type { GermanyContext } from './de';
export type { SwedenContext } from './se';
export type { FinlandContext } from './fi';
export type { FranceContext } from './fr';
export { GERMANY_DATA, evaluateGermany } from './de';
export { evaluateSweden } from './se';
export { evaluateFinland } from './fi';
export { evaluateFrance } from './fr';

export interface CountryRulesContext extends GermanyContext {
  /** France: explicit Quebec-residence flag for the differentiated-fee exemption. */
  quebecResident?: boolean;
}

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
  if (code === 'SE' || code === 'SWE' || code === 'SWEDEN' || code === 'SVERIGE') {
    return evaluateSweden(profile, ctx);
  }
  if (code === 'FI' || code === 'FIN' || code === 'FINLAND' || code === 'SUOMI') {
    return evaluateFinland(profile, ctx);
  }
  if (code === 'FR' || code === 'FRA' || code === 'FRANCE') {
    return evaluateFrance(profile, ctx);
  }
  return null;
}

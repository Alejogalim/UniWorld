/**
 * Country rules dispatcher (plan 44, W2.D). Pure and synchronous: the bundled
 * snapshot is already in memory, so a detail page gets verdicts in < 100 ms.
 * Add a country by importing its evaluator and extending the switch.
 */
import type { CountryRulesResult, Profile } from '../contracts';
import { evaluateGermany, type GermanyContext } from './de';
import { evaluateIreland, type IrelandContext } from './ie';
import { evaluateNetherlands, type NetherlandsContext } from './nl';
import { evaluateUnitedKingdom, type UnitedKingdomContext } from './uk';

export type { GermanyContext } from './de';
export type { IrelandContext } from './ie';
export type { NetherlandsContext } from './nl';
export type { UnitedKingdomContext } from './uk';
export { GERMANY_DATA, evaluateGermany } from './de';
export { evaluateIreland } from './ie';
export { evaluateNetherlands } from './nl';
export { evaluateUnitedKingdom } from './uk';

/**
 * Shared context: `region` narrows the UK nation (or "London" for maintenance
 * funds) and the German state; `institution` separates public from private
 * providers; `today` keeps the generated deadlines deterministic in tests.
 */
export interface CountryRulesContext extends GermanyContext, IrelandContext, UnitedKingdomContext {}

const UK_NATIONS: Record<string, UnitedKingdomContext['region']> = {
  ENGLAND: 'England',
  SCOTLAND: 'Scotland',
  WALES: 'Wales',
  'NORTHERN IRELAND': 'Northern Ireland',
  ULSTER: 'Northern Ireland',
};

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
  if (code === 'NL' || code === 'NLD' || code === 'NETHERLANDS' || code === 'HOLLAND') {
    return evaluateNetherlands(profile, ctx);
  }
  if (
    code === 'GB' ||
    code === 'GBR' ||
    code === 'UK' ||
    code === 'UNITED KINGDOM' ||
    code === 'GREAT BRITAIN' ||
    code in UK_NATIONS
  ) {
    const nation = UK_NATIONS[code];
    return evaluateUnitedKingdom(profile, nation ? { ...ctx, region: nation } : ctx);
  }
  if (code === 'IE' || code === 'IRL' || code === 'IRELAND' || code === 'EIRE') {
    return evaluateIreland(profile, ctx);
  }
  return null;
}

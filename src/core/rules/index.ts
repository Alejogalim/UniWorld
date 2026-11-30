/**
 * Country rules dispatcher (plan 44, W2.D). Pure and synchronous: the bundled
 * snapshots are already in memory, so a detail page gets verdicts in < 100 ms.
 * Add a country by importing its evaluator and extending the switch.
 */
import type { CountryRulesResult, Profile } from '../contracts';
import { evaluateAustralia, type AustraliaContext } from './au';
import { evaluateCanada, type CanadaContext } from './ca';
import { evaluateGermany, type GermanyContext } from './de';
import { evaluateFrance } from './fr';
import { evaluateFinland } from './fi';
import { evaluateItaly, type ItalyContext } from './it';
import { evaluateSpain, type SpainContext } from './es';
import { evaluateIreland, type IrelandContext } from './ie';
import { evaluateNetherlands, type NetherlandsContext } from './nl';
import { evaluateSweden } from './se';
import { evaluateUnitedKingdom, type UnitedKingdomContext } from './uk';
import { evaluateUnitedStates, type UnitedStatesContext } from './us';

export type { AustraliaContext } from './au';
export type { CanadaContext } from './ca';
export type { GermanyContext } from './de';
export type { FinlandContext } from './fi';
export type { FranceContext } from './fr';
export type { ItalyContext } from './it';
export type { SpainContext } from './es';
export type { IrelandContext } from './ie';
export type { NetherlandsContext } from './nl';
export type { SwedenContext } from './se';
export type { UnitedKingdomContext } from './uk';
export type { UnitedStatesContext } from './us';
export { evaluateAustralia } from './au';
export { evaluateCanada } from './ca';
export { GERMANY_DATA, evaluateGermany } from './de';
export { evaluateFinland } from './fi';
export { evaluateFrance } from './fr';
export { evaluateItaly } from './it';
export { evaluateSpain } from './es';
export { evaluateIreland } from './ie';
export { evaluateNetherlands } from './nl';
export { evaluateSweden } from './se';
export { evaluateUnitedKingdom } from './uk';
export { evaluateUnitedStates } from './us';

/**
 * Shared context: `region` narrows the UK nation (or "London" for maintenance
 * funds), the German state and the UK nation; `institution` separates public
 * from private providers; `today` keeps the generated deadlines deterministic
 * in tests. `quebecResident` is France's differentiated-fee exemption flag.
 */
export interface CountryRulesContext
  extends AustraliaContext,
    CanadaContext,
    GermanyContext,
    IrelandContext,
    ItalyContext,
    NetherlandsContext,
    SpainContext,
    UnitedKingdomContext,
    UnitedStatesContext {
  quebecResident?: boolean;
}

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
  if (code === 'SE' || code === 'SWE' || code === 'SWEDEN' || code === 'SVERIGE') {
    return evaluateSweden(profile, ctx);
  }
  if (code === 'FI' || code === 'FIN' || code === 'FINLAND' || code === 'SUOMI') {
    return evaluateFinland(profile, ctx);
  }
  if (code === 'FR' || code === 'FRA' || code === 'FRANCE') {
    return evaluateFrance(profile, ctx);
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
  if (code === 'ES' || code === 'ESP' || code === 'SPAIN' || code === 'ESPAÑA' || code === 'ESPANA') {
    return evaluateSpain(profile, ctx);
  }
  if (code === 'IT' || code === 'ITA' || code === 'ITALY' || code === 'ITALIA') {
    return evaluateItaly(profile, ctx);
  }
  if (code === 'CA' || code === 'CAN' || code === 'CANADA') {
    return evaluateCanada(profile, ctx);
  }
  if (code === 'US' || code === 'USA' || code === 'UNITED STATES' || code === 'UNITED STATES OF AMERICA') {
    return evaluateUnitedStates(profile, ctx);
  }
  if (code === 'AU' || code === 'AUS' || code === 'AUSTRALIA') {
    return evaluateAustralia(profile, ctx);
  }
  return null;
}

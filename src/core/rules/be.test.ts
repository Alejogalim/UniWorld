import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateBelgium, evaluateCountryRules } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Ana',
    primaryLang: 'es',
    uiLang: 'es',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

describe('Belgian (Flemish) fees', () => {
  it('charges EU/EEA students the standard €1,181.40 for 2026/27', () => {
    const result = evaluateBelgium(student({ nationalities: ['FR'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toEqual({ amount: 1181.4, currency: 'EUR', period: 'year' });
    expect(result.defaultFee.reason).toContain('2026/27');
  });

  it('quotes the €5,300-12,000 range for non-EU/EEA students', () => {
    const result = evaluateBelgium(student({ nationalities: ['CN'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('5,300-12,000');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateBelgium(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Belgian visa and language', () => {
  it('exempts EEA and Swiss students and quotes €1,062 per month for the others', () => {
    expect(evaluateBelgium(student({ nationalities: ['NL'] })).visa.value.required).toBe(false);
    const third = evaluateBelgium(student({ nationalities: ['NG'] }));
    expect(third.visa.value.required).toBe(true);
    expect(third.visa.value.fundsProof).toEqual({ amount: 1062, currency: 'EUR', period: 'month' });
    expect(third.visa.reason).toContain('12,744');
  });

  it('states the English B2 and Dutch B2 levels', () => {
    const result = evaluateBelgium(student({ nationalities: ['ES'] }));
    expect(result.languageFloor.value).toContain('B2');
    expect(result.languageFloor.citation?.url).toContain('studyinflanders.be');
  });

  it('does not claim a foreign diploma is automatically equivalent', () => {
    const result = evaluateBelgium(
      student({ nationalities: ['ES'], diploma: { kind: 'NATIONAL', country: 'ES', name: 'Bachillerato' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('not automatically');
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('BE', student({ nationalities: ['FR'] }))?.country).toBe('BE');
  });
});

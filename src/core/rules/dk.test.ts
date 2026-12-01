import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateDenmark } from './index';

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

describe('Danish fees', () => {
  it('makes higher education free for EU/EEA students', () => {
    const result = evaluateDenmark(student({ nationalities: ['SE'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'DKK', period: 'year' });
    expect(result.visa.value.required).toBe(false);
  });

  it('quotes the DKK 45,000-120,000 range for non-EU students without a national amount', () => {
    const result = evaluateDenmark(student({ nationalities: ['IN'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('45,000-120,000');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateDenmark(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Danish permit, deadline and language', () => {
  it('quotes the SIRI self-support of DKK 7,426 per month', () => {
    const result = evaluateDenmark(student({ nationalities: ['KE'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({ amount: 7426, currency: 'DKK', period: 'month' });
    expect(result.visa.reason).toContain('89,112');
    expect(result.visa.reason).toContain('3,060');
  });

  it('publishes the Optagelse.dk deadline of the intake year', () => {
    const result = evaluateDenmark(student({ nationalities: ['SE'], intakeYear: 2027 }), {
      today: '2026-11-30',
    });
    expect(result.routes[0]?.name).toBe('Optagelse.dk');
    expect(result.routes[0]?.deadlines[0]?.date).toBe('2027-03-15');
  });

  it('states the English B and Danish national minimum', () => {
    const result = evaluateDenmark(student({ nationalities: ['ES'] }));
    expect(result.languageFloor.value).toContain('English B');
    expect(result.languageFloor.value).toContain('Studieprøven');
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('DK', student({ nationalities: ['SE'] }))?.country).toBe('DK');
  });
});

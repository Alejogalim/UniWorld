import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluatePortugal } from './index';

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

describe('Portuguese fees', () => {
  it('sends an EU student to the national contest and publishes no national amount', () => {
    const result = evaluatePortugal(student({ nationalities: ['ES'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.feeStatus.reason).toContain('concurso nacional de acesso');
    expect(result.defaultFee.value).toBeNull();
  });

  it('sends a non-EU student to the international-student contest', () => {
    const result = evaluatePortugal(student({ nationalities: ['BR'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('concurso especial');
    expect(result.routes[0]?.name).toContain('International-student contest');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluatePortugal(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Portuguese visa and language', () => {
  it('exempts EU/EEA citizens from the long-stay visa and requires it from others', () => {
    expect(evaluatePortugal(student({ nationalities: ['IT'] })).visa.value.required).toBe(false);
    const third = evaluatePortugal(student({ nationalities: ['CN'] }));
    expect(third.visa.value.required).toBe(true);
    expect(third.visa.reason).toContain('90 days');
  });

  it('reports no national language floor', () => {
    expect(evaluatePortugal(student({ nationalities: ['ES'] })).languageFloor.value).toBeNull();
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('PT', student({ nationalities: ['ES'] }))?.country).toBe('PT');
  });
});

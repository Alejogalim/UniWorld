import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateCzechia } from './index';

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

describe('Czech fees', () => {
  it('marks the Czech-taught route tuition-free for an EU student', () => {
    const result = evaluateCzechia(student({ nationalities: ['DE'] }));
    expect(result.feeStatus.value).toBe('exempt');
    expect(result.feeStatus.reason).toContain('regardless of nationality');
    expect(result.defaultFee.value).toBeNull();
  });

  it('gives a non-EU student the same fee answer and still requires a permit', () => {
    const result = evaluateCzechia(student({ nationalities: ['US'] }));
    expect(result.feeStatus.value).toBe('exempt');
    expect(result.defaultFee.reason).toContain('6,000');
    expect(result.visa.value.required).toBe(true);
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateCzechia(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Czech visa and language', () => {
  it('exempts EU/EEA and Swiss students from the visa but keeps the residence registration', () => {
    const result = evaluateCzechia(student({ nationalities: ['ES'] }));
    expect(result.visa.value.required).toBe(false);
    expect(result.visa.reason).toContain('Foreign Police');
  });

  it('states the B2 Czech requirement', () => {
    expect(evaluateCzechia(student({ nationalities: ['DE'] })).languageFloor.value).toContain('B2');
  });

  it('dispatches on the country name and code', () => {
    expect(evaluateCountryRules('CZ', student({ nationalities: ['DE'] }))?.country).toBe('CZ');
    expect(evaluateCountryRules('Czech Republic', student({ nationalities: ['DE'] }))?.country).toBe('CZ');
  });
});

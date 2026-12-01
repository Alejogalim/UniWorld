import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateSwitzerland } from './index';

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

describe('Swiss fees', () => {
  it('treats Swiss-domiciled students at the domestic rate', () => {
    const result = evaluateSwitzerland(student({ nationalities: ['CH'], residence: 'CH' }));
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('435');
  });

  it('charges EU/EEA students who move to Switzerland the cantonal foreign rate', () => {
    const result = evaluateSwitzerland(student({ nationalities: ['DE'], residence: 'DE' }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('4,000');
    expect(result.feeStatus.reason).toContain('EU/EEA nationality does not lower the fee');
  });

  it('gives a non-EU student the same cantonal status with no national default', () => {
    const result = evaluateSwitzerland(student({ nationalities: ['NG'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national default');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateSwitzerland(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Swiss residence and language', () => {
  it('sends EU/EFTA students to the cantonal registration instead of a visa', () => {
    const result = evaluateSwitzerland(student({ nationalities: ['FR'] }));
    expect(result.visa.value.required).toBe(false);
    expect(result.visa.reason).toContain('90 days');
  });

  it('requires a permit before arrival for other nationals and leaves the amount cantonal', () => {
    const result = evaluateSwitzerland(student({ nationalities: ['IN'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toBeUndefined();
    expect(result.visa.reason).toContain('cantonal');
  });

  it('reports no national language floor', () => {
    expect(evaluateSwitzerland(student({ nationalities: ['DE'] })).languageFloor.value).toBeNull();
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('CH', student({ nationalities: ['DE'] }))?.country).toBe('CH');
  });
});

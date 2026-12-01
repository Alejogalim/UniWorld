import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluatePoland } from './index';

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

describe('Polish fees', () => {
  it('gives EU/EEA students the statutory exemption for Polish-taught full-time studies', () => {
    const result = evaluatePoland(student({ nationalities: ['ES'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.feeStatus.reason).toContain('conducted in Polish');
    expect(result.defaultFee.value).toBeNull();
  });

  it('leaves non-EU students on the institution-set fee', () => {
    const result = evaluatePoland(student({ nationalities: ['NG'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national fee');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluatePoland(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Polish visa, route and language', () => {
  it('lets EU citizens in with a travel document and requires a type D visa for others', () => {
    expect(evaluatePoland(student({ nationalities: ['DE'] })).visa.value.required).toBe(false);
    const third = evaluatePoland(student({ nationalities: ['IN'] }));
    expect(third.visa.value.required).toBe(true);
    expect(third.visa.reason).toContain('type D');
    expect(third.visa.reason).toContain('PLN 340');
  });

  it('sends admission to the institution and states the B2 language check', () => {
    const result = evaluatePoland(student({ nationalities: ['ES'] }));
    expect(result.routes[0]?.name).toContain('no national portal');
    expect(result.routes[0]?.deadlines).toEqual([]);
    expect(result.languageFloor.value).toContain('B2');
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('PL', student({ nationalities: ['ES'] }))?.country).toBe('PL');
  });
});

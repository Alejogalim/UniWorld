import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateUnitedStates } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Alex',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const US_HSD = { kind: 'US_HSD' as const, country: 'US' };
const COLOMBIAN_BACHILLERATO = {
  kind: 'NATIONAL' as const,
  country: 'CO',
  name: 'Bachillerato',
};

describe('US fee class', () => {
  it('gives a US national home status but no default fee, because in-state depends on the state', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['US'] }));
    expect(result.feeStatus.value).toBe('home');
    expect(result.feeStatus.reason).toContain('state-residency');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('state');
  });

  it('charges a non-US national the international rate and cites the F-1 in-state rule', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['CO'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('F-1');
    expect(result.feeStatus.reason).toContain('federal financial aid');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.citation?.url).toContain('uillinois.edu');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateUnitedStates(student());
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('US recognition', () => {
  it('treats a US high school diploma as direct entry', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['US'], diploma: US_HSD }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.citation?.url).toContain('commonapp.org');
  });

  it('treats the IB Diploma as a recognised secondary credential', () => {
    const result = evaluateUnitedStates(
      student({ nationalities: ['CO'], diploma: { kind: 'IB', country: 'CO' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('credit');
  });

  it('refuses to call AP exams a school-leaving diploma', () => {
    const result = evaluateUnitedStates(
      student({ nationalities: ['US'], diploma: { kind: 'AP', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('not a school-leaving diploma');
  });

  it('sends a foreign secondary diploma to the university and a NACES evaluation', () => {
    const result = evaluateUnitedStates(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_BACHILLERATO }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('NACES');
    expect(result.recognition.citation?.url).toContain('naces.org');
  });

  it('asks for the diploma when it is missing', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['US'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('US route, visa and language floor', () => {
  it('publishes typical Common App early and regular deadlines for the intake year', () => {
    const result = evaluateUnitedStates(
      student({ nationalities: ['CO'], intakeYear: 2027 }),
      { today: '2026-11-30' },
    );
    expect(result.routes[0]?.name).toBe('Common App');
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2026-11-01',
      '2027-01-15',
    ]);
    expect(result.routes[0]?.deadlines[0]?.label).toContain('typical');
    expect(result.routes[1]?.name).toContain('Coalition');
    expect(result.routes[2]?.name).toContain('Direct');
  });

  it('drops the deadlines that already passed without an intake year', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['CO'] }), {
      today: '2026-11-30',
    });
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual(['2027-01-15']);
  });

  it('exempts US citizens and permanent residents from the F-1 route', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['US'] }));
    expect(result.visa.value.required).toBe(false);
  });

  it('requires F-1 status, the SEVIS fee and proof of funds for a non-US national', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['CO'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toBeUndefined();
    expect(result.visa.reason).toContain('US$350');
    expect(result.visa.reason).toContain('I-20');
    expect(result.visa.citation?.url).toContain('ice.gov');
  });

  it('leaves English to each university instead of inventing a national floor', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['CO'] }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('Each university');
    expect(result.languageFloor.citation?.url).toContain('commonapp.org');
  });
});

describe('US dispatch and citations', () => {
  it('dispatches the US country names', () => {
    for (const name of ['US', 'usa', 'United States', 'United States of America']) {
      expect(evaluateCountryRules(name, student({ nationalities: ['US'] }))?.country).toBe('US');
    }
  });

  it('cites a source for every verdict and explains every null', () => {
    const result = evaluateUnitedStates(student({ nationalities: ['CO'] }));
    for (const verdict of [
      result.feeStatus,
      result.defaultFee,
      result.recognition,
      result.visa,
      result.languageFloor,
    ]) {
      expect(verdict.citation?.url).toMatch(/^https:\/\//);
      expect(verdict.citation?.effectiveYear).toBe(2026);
      expect(verdict.reason.length).toBeGreaterThan(20);
    }
  });
});

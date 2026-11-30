import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateAustralia, evaluateCountryRules } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Taylor',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const NSW_HSC = { kind: 'NATIONAL' as const, country: 'AU', name: 'NSW HSC' };
const US_HSD = { kind: 'US_HSD' as const, country: 'US' };

describe('Australian fee class', () => {
  it('gives an Australian citizen domestic status with no default fee', () => {
    const result = evaluateAustralia(student({ nationalities: ['AU'] }));
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('Commonwealth supported place');
    expect(result.feeStatus.citation?.url).toContain('studyassist.gov.au');
  });

  it('treats a New Zealand citizen as domestic', () => {
    const result = evaluateAustralia(student({ nationalities: ['NZ'] }));
    expect(result.feeStatus.value).toBe('home');
  });

  it('charges a non-Australian the full international fee', () => {
    const result = evaluateAustralia(student({ nationalities: ['IN'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('CRICOS');
    expect(result.defaultFee.value).toBeNull();
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateAustralia(student());
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
  });
});

describe('Australian recognition', () => {
  it('treats an Australian Year 12 qualification as direct entry', () => {
    const result = evaluateAustralia(student({ nationalities: ['AU'], diploma: NSW_HSC }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('ATAR');
  });

  it('treats the IB Diploma as equivalent to Australian Year 12', () => {
    const result = evaluateAustralia(
      student({ nationalities: ['IN'], diploma: { kind: 'IB', country: 'IN' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('Combined Rank');
    expect(result.recognition.citation?.url).toContain('uac.edu.au');
  });

  it('sends other overseas qualifications to the university', () => {
    const result = evaluateAustralia(
      student({ nationalities: ['US'], diploma: US_HSD }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('directly to the university');
  });

  it('asks for the diploma when it is missing', () => {
    const result = evaluateAustralia(student({ nationalities: ['AU'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Australian route, visa and language floor', () => {
  it('publishes the UAC 2027 international deadlines and the state centres', () => {
    const result = evaluateAustralia(
      student({ nationalities: ['IN'], intakeYear: 2027 }),
      { today: '2026-11-30' },
    );
    expect(result.routes[0]?.name).toContain('UAC');
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2026-12-10',
      '2027-01-15',
    ]);
    expect(result.routes.map((route) => route.name)).toEqual([
      'UAC (NSW and ACT)',
      'VTAC (Victoria)',
      'QTAC (Queensland)',
      'SATAC (South Australia and Northern Territory)',
      'TISC (Western Australia)',
      'Direct to the university',
    ]);
  });

  it('exempts Australian citizens from the student visa', () => {
    expect(evaluateAustralia(student({ nationalities: ['AU'] })).visa.value.required).toBe(false);
  });

  it('exempts New Zealand citizens from applying for a visa before travel', () => {
    const result = evaluateAustralia(student({ nationalities: ['NZ'] }));
    expect(result.visa.value.required).toBe(false);
    expect(result.visa.reason).toContain('Special Category visa');
    expect(result.visa.citation?.url).toContain('homeaffairs.gov.au');
  });

  it('requires a subclass 500 with AUD 29,710 of living costs and the visa charge', () => {
    const result = evaluateAustralia(student({ nationalities: ['IN'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({ amount: 29710, currency: 'AUD', period: 'year' });
    expect(result.visa.reason).toContain('OSHC');
    expect(result.visa.reason).toContain('AUD 2,500');
    expect(result.visa.reason).toContain('Onshore Application Charge');
    expect(result.visa.reason).toContain('AUD 1,500');
  });

  it('exempts UK, US, Canadian, NZ and Irish passport holders from English evidence', () => {
    for (const nationality of ['GB', 'US', 'CA', 'NZ', 'IE']) {
      const result = evaluateAustralia(student({ nationalities: [nationality] }));
      expect(result.languageFloor.value).toBeNull();
    }
  });

  it('states the current IELTS/PTE/TOEFL minimum for other nationalities', () => {
    const result = evaluateAustralia(student({ nationalities: ['IN'] }));
    expect(result.languageFloor.value).toBe('IELTS Academic 6.0');
    expect(result.languageFloor.reason).toContain('PTE Academic 47');
    expect(result.languageFloor.reason).toContain('TOEFL iBT 67');
    expect(result.languageFloor.reason).toContain('5.5');
  });

  it('marks the language floor answerable once nationality is known', () => {
    const result = evaluateAustralia(student());
    expect(result.languageFloor.value).toBe('IELTS Academic 6.0');
    expect(result.languageFloor.needs).toContain('nationalities');
  });
});

describe('Australian dispatch and citations', () => {
  it('dispatches the Australian country names', () => {
    for (const name of ['AU', 'aus', 'Australia']) {
      expect(evaluateCountryRules(name, student({ nationalities: ['AU'] }))?.country).toBe('AU');
    }
  });

  it('cites a source for every verdict and explains every null', () => {
    const result = evaluateAustralia(student({ nationalities: ['IN'] }));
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

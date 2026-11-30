import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateFinland } from './index';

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

const IB_DIPLOMA = { kind: 'IB' as const, country: 'CO', examYear: 2026 };
const COLOMBIAN_DIPLOMA = {
  kind: 'NATIONAL' as const,
  country: 'CO',
  name: 'Título de Bachiller Académico',
};

describe('Finnish fees', () => {
  it('gives EU/EEA/CH nationals free tuition', () => {
    for (const nationality of ['ES', 'DE', 'CH']) {
      const result = evaluateFinland(
        student({ nationalities: [nationality], diploma: COLOMBIAN_DIPLOMA }),
      );
      expect(result.feeStatus.value).toBe('eu');
      expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'year' });
      expect(result.visa.value.required).toBe(false);
    }
  });

  it('gives Finnish nationals home status', () => {
    const result = evaluateFinland(
      student({ nationalities: ['FI'], diploma: { kind: 'NATIONAL', country: 'FI' } }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'year' });
    expect(result.recognition.value).toBe('direct');
  });

  it('sends non-EU students to the €9k–20k range and the €100 application fee', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('9,000');
    expect(result.feeStatus.reason).toContain('20,000');
    expect(result.feeStatus.reason).toContain('€100');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national amount');
  });

  it('leaves fees and visa unknown without nationality', () => {
    const result = evaluateFinland(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Finnish recognition', () => {
  it('accepts an IB diploma from the Studyinfo eligibility list', () => {
    const result = evaluateFinland(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('International Baccalaureate');
    expect(result.recognition.citation?.url).toContain('how-to-apply-for-bachelors-and-masters');
  });

  it('accepts a European Baccalaureate', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: { kind: 'EUROPEAN_BAC', country: 'BE' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('European Baccalaureate');
  });

  it('leaves a foreign national diploma to the institution and FNAE', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('FNAE');
    expect(result.recognition.citation?.url).toContain('oph.fi');
  });

  it('asks for the diploma when missing', () => {
    const result = evaluateFinland(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Finnish routes and language', () => {
  it('generates the 2027 joint-application windows', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2027 }),
    );
    const route = result.routes[0];
    const dates = route.deadlines.map((deadline) => deadline.date);
    expect(dates).toEqual(['2027-01-21', '2027-03-23', '2027-09-10']);
    expect(route.deadlines[0].label).toContain('7 January');
    expect(route.deadlines[0].label).toContain('21 January');
    expect(route.deadlines[2].intake).toBe('2028-spring');
    expect(route.url).toContain('joint-application-to-higher-education');
  });

  it('resolves 2027 from today 2026-11-30', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
      { today: '2026-11-30' },
    );
    expect(result.routes[0].deadlines.map((deadline) => deadline.date)).toContain('2027-01-21');
  });

  it('cites €800/month and the €9,600 annual figure', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.visa.value.fundsProof).toEqual({
      amount: 800,
      currency: 'EUR',
      period: 'month',
    });
    expect(result.visa.reason).toContain('9,600');
    expect(result.visa.citation?.url).toContain('migri.fi');
  });

  it('states explicitly that Finland has no national English floor', () => {
    const result = evaluateFinland(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('no national language floor');
  });
});

describe('Finnish dispatcher and citations', () => {
  it('answers for FI codes and aliases', () => {
    for (const code of ['FI', 'FIN', 'Finland', 'suomi']) {
      expect(evaluateCountryRules(code, student({ nationalities: ['CO'] }))?.country).toBe('FI');
    }
  });

  it('gives every verdict a citation', () => {
    const result = evaluateFinland(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    for (const verdict of [
      result.feeStatus,
      result.defaultFee,
      result.recognition,
      result.visa,
      result.languageFloor,
    ]) {
      expect(verdict.citation?.url).toMatch(/^https:\/\//);
    }
  });
});

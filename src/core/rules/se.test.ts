import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateSweden } from './index';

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

describe('Swedish fees', () => {
  it('gives EU/EEA nationals free tuition and no application fee', () => {
    for (const nationality of ['ES', 'DE', 'NO']) {
      const result = evaluateSweden(
        student({ nationalities: [nationality], diploma: COLOMBIAN_DIPLOMA }),
      );
      expect(result.feeStatus.value).toBe('eu');
      expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'SEK', period: 'year' });
      expect(result.feeStatus.reason).toContain('no application or tuition fees');
      expect(result.visa.value.required).toBe(false);
    }
  });

  it('gives Swedish nationals home status', () => {
    const result = evaluateSweden(
      student({
        nationalities: ['SE'],
        diploma: { kind: 'NATIONAL', country: 'SE', name: 'Gymnasieexamen' },
      }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'SEK', period: 'year' });
    expect(result.visa.value.required).toBe(false);
    expect(result.recognition.value).toBe('direct');
  });

  it('marks non-EU students international, cites the SEK 900 application fee and invents no tuition amount', () => {
    const result = evaluateSweden(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('SEK 900');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national amount');
    expect(result.feeStatus.citation?.url).toContain('universityadmissions.se');
  });

  it('leaves fees and visa unknown when nationality is missing', () => {
    const result = evaluateSweden(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });

  it('gives Swiss citizens a residence permit but no entry visa', () => {
    const result = evaluateSweden(student({ nationalities: ['CH'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.reason).toContain('no entry visa');
    expect(result.feeStatus.value).toBe('eu');
  });
});

describe('Swedish recognition', () => {
  it('accepts an IB diploma for the general entry requirements', () => {
    const result = evaluateSweden(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('IB Diploma');
    expect(result.recognition.citation?.url).toContain('ib-studies');
  });

  it('asks for the diploma when the profile has none', () => {
    const result = evaluateSweden(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });

  it('does not guess a foreign national diploma: points to UHR', () => {
    const result = evaluateSweden(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('UHR');
    expect(result.recognition.citation?.url).toContain('uhr.se');
  });
});

describe('Swedish routes and language', () => {
  it('generates the autumn 2027 first and second round deadlines', () => {
    const result = evaluateSweden(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2027 }),
    );
    const route = result.routes.find((entry) => entry.name === 'universityadmissions.se');
    expect(route).toBeDefined();
    const dates = route!.deadlines.map((deadline) => deadline.date);
    expect(dates).toContain('2027-01-15');
    expect(dates).toContain('2027-02-01');
    expect(dates).toContain('2027-04-15');
    expect(dates).toContain('2027-04-23');
    expect(route!.deadlines.every((deadline) => deadline.intake === '2027-autumn')).toBe(true);
  });

  it('resolves the next intake from today and hides past rounds', () => {
    const result = evaluateSweden(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
      { today: '2026-11-30' },
    );
    const dates = result.routes[0].deadlines.map((deadline) => deadline.date);
    expect(dates[0]).toBe('2027-01-15');
    expect(dates.every((date) => date >= '2026-11-30')).toBe(true);
  });

  it('states the English 6 test table', () => {
    const result = evaluateSweden(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    const floor = result.languageFloor.value ?? '';
    expect(floor).toContain('IELTS Academic 6.5');
    expect(floor).toContain('TOEFL iBT 90');
    expect(floor).toContain('PTE Academic 62');
    expect(floor).toContain('Cambridge C1 Advanced 180');
    expect(result.languageFloor.citation?.url).toContain('english-language-requirements');
  });

  it('cites the 2026 maintenance amount for non-EU students', () => {
    const result = evaluateSweden(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.visa.value.fundsProof).toEqual({
      amount: 10656,
      currency: 'SEK',
      period: 'month',
    });
    expect(result.visa.reason).toContain('10,656');
  });
});

describe('Swedish dispatcher and citations', () => {
  it('answers for SE codes and aliases', () => {
    for (const code of ['SE', 'SWE', 'Sweden', 'sverige']) {
      expect(evaluateCountryRules(code, student({ nationalities: ['CO'] }))?.country).toBe('SE');
    }
  });

  it('gives every verdict a citation and every route a URL', () => {
    const result = evaluateSweden(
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
    for (const route of result.routes) {
      expect(route.url).toMatch(/^https:\/\//);
    }
  });
});

import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateItaly } from './index';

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

const GOOD_IB = {
  predictedTotal: 38,
  subjects: [
    { name: 'Mathematics AA', level: 'HL' as const, score: 7 },
    { name: 'Physics', level: 'HL' as const, score: 7 },
    { name: 'Economics', level: 'HL' as const, score: 6 },
    { name: 'Spanish A', level: 'SL' as const, score: 6 },
    { name: 'English B', level: 'SL' as const, score: 6 },
    { name: 'History', level: 'SL' as const, score: 6 },
  ],
};

describe('Italian fees', () => {
  it('keeps the ISEE-based contribution open for EU nationals', () => {
    for (const nationality of ['ES', 'DE', 'CH']) {
      const result = evaluateItaly(
        student({ nationalities: [nationality], diploma: { kind: 'NATIONAL', country: 'DE', name: 'Abitur' } }),
      );
      expect(result.feeStatus.value).toBe('eu');
      expect(result.defaultFee.value).toBeNull();
      expect(result.feeStatus.reason).toContain('ISEE');
      expect(result.feeStatus.reason).toContain('no national tuition');
    }
  });

  it('sends non-EU students to the ISEE parificato and the maximum band', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('ISEE parificato');
    expect(result.feeStatus.reason).toContain('maximum band');
    expect(result.feeStatus.reason).toContain('€200');
    expect(result.feeStatus.citation?.url).toContain('uniba.it');
  });

  it('gives Italian nationals the home status with no national amount', () => {
    const result = evaluateItaly(
      student({ nationalities: ['IT'], diploma: { kind: 'NATIONAL', country: 'IT', name: 'Diploma di maturità' } }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national amount');
  });

  it('leaves private institutions without a default', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { institution: 'private' },
    );
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('Private');
  });

  it('leaves fees and visa unknown without nationality', () => {
    const result = evaluateItaly(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Italian recognition', () => {
  it('accepts an IB diploma that meets every Annex 1 condition', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, grades: { ib: GOOD_IB } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('Annex 1');
    expect(result.recognition.reason).toContain('24');
    expect(result.recognition.citation?.url).toContain('Allegato_1');
  });

  it('rejects an IB total below 24 points', () => {
    const result = evaluateItaly(
      student({
        nationalities: ['CO'],
        diploma: IB_DIPLOMA,
        grades: { ib: { predictedTotal: 22, subjects: GOOD_IB.subjects } },
      }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('below the 24-point minimum');
  });

  it('asks for IB grades when they are missing', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('grades');
  });

  it('accepts a US High School Diploma with three APs', () => {
    const result = evaluateItaly(
      student({
        nationalities: ['US'],
        diploma: { kind: 'US_HSD', country: 'US' },
        grades: {
          ap: {
            exams: [
              { name: 'Calculus AB', score: 4 },
              { name: 'Physics 1', score: 4 },
              { name: 'English Language', score: 3 },
            ],
          },
        },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('Advanced Placements');
  });

  it('asks for an extra year when a US High School Diploma stands alone', () => {
    const result = evaluateItaly(
      student({ nationalities: ['US'], diploma: { kind: 'US_HSD', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('one_year_study');
    expect(result.recognition.needs).toContain('grades');
    expect(result.recognition.needs).toContain('universityYearsCompleted');
  });

  it('accepts three A-levels', () => {
    const result = evaluateItaly(
      student({ nationalities: ['GB'], diploma: { kind: 'A_LEVELS', country: 'GB' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('Three GCE/IGCE A-levels');
  });

  it('accepts the European Baccalaureate', () => {
    const result = evaluateItaly(
      student({ nationalities: ['DE'], diploma: { kind: 'EUROPEAN_BAC', country: 'BE' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('European Baccalaureate');
  });

  it('accepts an EU national diploma under the Lisbon Convention', () => {
    const result = evaluateItaly(
      student({ nationalities: ['DE'], diploma: { kind: 'NATIONAL', country: 'DE', name: 'Abitur' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('12 years');
    expect(result.recognition.reason).toContain('Law 148/2002');
  });

  it('flags the 12-year question for a Colombian Bachiller and asks for university years', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('12 years');
    expect(result.recognition.reason).toContain('CIMEA');
    expect(result.recognition.needs).toContain('universityYearsCompleted');
  });

  it('asks for the diploma when missing', () => {
    const result = evaluateItaly(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Italian routes, visa and language', () => {
  it('keeps the 30 November 2026 visa deadline for the 2026/27 cycle', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2026 }),
    );
    const universitaly = result.routes.find((route) => route.name.startsWith('Universitaly'));
    expect(universitaly!.deadlines.map((deadline) => deadline.date)).toEqual(['2026-11-30']);
    expect(universitaly!.deadlines[0].label).toContain('validated by the university');
    expect(universitaly!.url).toContain('universitaly');
  });

  it('keeps the 31 October 2027 visa deadline for 2027/28', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2027 }),
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toEqual(['2027-10-31']);
  });

  it('publishes no date for a cycle the circolare does not cover', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2028 }),
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toEqual([]);
    expect(result.routes.every((route) => route.url.includes('universitaly'))).toBe(true);
  });

  it('resolves 2027 after the 2026 deadline has passed', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
      { today: '2026-12-01' },
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toEqual(['2027-10-31']);
  });

  it('cites the €10,179.85 yearly funds requirement', () => {
    const result = evaluateItaly(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.visa.value.fundsProof).toEqual({
      amount: 10179.85,
      currency: 'EUR',
      period: 'year',
    });
    expect(result.visa.reason).toContain('Universitaly');
    expect(result.visa.reason).toContain('eight working days');
    expect(result.visa.citation?.url).toContain('Circolare_2026-2027');
  });

  it('drops the Italian language floor when Annex 2 exempts the diploma', () => {
    const euroBac = evaluateItaly(
      student({ nationalities: ['DE'], diploma: { kind: 'EUROPEAN_BAC', country: 'BE' } }),
    );
    expect(euroBac.languageFloor.value).toBeNull();
    expect(euroBac.languageFloor.reason).toContain('exempt');

    const italian = evaluateItaly(
      student({ nationalities: ['IT'], diploma: { kind: 'NATIONAL', country: 'IT', name: 'Diploma di maturità' } }),
    );
    expect(italian.languageFloor.value).toBeNull();
  });

  it('states the B2 Italian rule and its exemptions', () => {
    const result = evaluateItaly(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.languageFloor.value).toBe('B2 Italian');
    expect(result.languageFloor.reason).toContain('Annex 2');
    expect(result.languageFloor.reason).toContain('Perugia');
    expect(result.languageFloor.reason).toContain('language of instruction');
  });
});

describe('Italian dispatcher and citations', () => {
  it('answers for IT codes and aliases', () => {
    for (const code of ['IT', 'ITA', 'Italy', 'Italia']) {
      expect(evaluateCountryRules(code, student({ nationalities: ['CO'] }))?.country).toBe('IT');
    }
  });

  it('gives every verdict a citation and every route a URL', () => {
    const result = evaluateItaly(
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
      expect(verdict.citation?.effectiveYear).toBeGreaterThanOrEqual(2024);
    }
    for (const route of result.routes) {
      expect(route.url).toMatch(/^https:\/\//);
    }
  });
});

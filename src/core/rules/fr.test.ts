import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateFrance } from './index';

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

describe('French fees', () => {
  it('charges the €178 national rate to EU/EEA/CH nationals', () => {
    for (const nationality of ['ES', 'DE', 'CH']) {
      const result = evaluateFrance(
        student({ nationalities: [nationality], diploma: COLOMBIAN_DIPLOMA }),
      );
      expect(result.feeStatus.value).toBe('eu');
      expect(result.defaultFee.value).toEqual({ amount: 178, currency: 'EUR', period: 'year' });
      expect(result.visa.value.required).toBe(false);
    }
  });

  it('charges the €178 national rate to French nationals and recognises the French bac', () => {
    const result = evaluateFrance(
      student({
        nationalities: ['FR'],
        diploma: { kind: 'NATIONAL', country: 'FR', name: 'Baccalauréat général' },
      }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 178, currency: 'EUR', period: 'year' });
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('Parcoursup');
  });

  it('charges €2,902 to non-EU students and lists exemptions and waivers', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 2902, currency: 'EUR', period: 'year' });
    expect(result.feeStatus.reason).toContain('Quebec');
    expect(result.feeStatus.reason).toContain('waiver');
  });

  it('exempts Quebec residents through the context flag and region', () => {
    const viaFlag = evaluateFrance(
      student({ nationalities: ['CA'], diploma: COLOMBIAN_DIPLOMA }),
      { quebecResident: true },
    );
    expect(viaFlag.feeStatus.value).toBe('exempt');
    expect(viaFlag.defaultFee.value).toEqual({ amount: 178, currency: 'EUR', period: 'year' });
    expect(viaFlag.feeStatus.reason).toContain('Quebec residents');

    const viaRegion = evaluateFrance(
      student({ nationalities: ['CA'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'Québec' },
    );
    expect(viaRegion.feeStatus.value).toBe('exempt');
  });

  it('exempts a non-EU student attached to a French tax household for more than two years', () => {
    const result = evaluateFrance(
      student({
        nationalities: ['CO'],
        residence: 'FR',
        residenceYears: 3,
        diploma: COLOMBIAN_DIPLOMA,
      }),
    );
    expect(result.feeStatus.value).toBe('exempt');
    expect(result.feeStatus.reason).toContain('French tax household');
  });

  it('keeps a non-EU student with two years or less in France on the differentiated rate', () => {
    const result = evaluateFrance(
      student({
        nationalities: ['CO'],
        residence: 'FR',
        residenceYears: 2,
        diploma: COLOMBIAN_DIPLOMA,
      }),
    );
    expect(result.feeStatus.value).toBe('international');
  });

  it('does not invent a private-institution fee', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { institution: 'private' },
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('Private');
  });

  it('leaves fees and visa unknown without nationality', () => {
    const result = evaluateFrance(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('French recognition', () => {
  it('treats the European Baccalaureate like the French bac', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: { kind: 'EUROPEAN_BAC', country: 'BE' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('European Baccalaureate');
  });

  it('does not pretend an IB diploma is an automatic equivalence; routes it through DAP', () => {
    const result = evaluateFrance(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('DAP');
    expect(result.recognition.reason).toContain('ENIC-NARIC');
    expect(result.recognition.citation?.url).toContain('france-education-international');
  });

  it('asks for the diploma when missing', () => {
    const result = evaluateFrance(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('French routes and language', () => {
  it('generates the 2027 Parcoursup and DAP deadlines', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2027 }),
    );
    const parcoursup = result.routes.find((route) => route.name.startsWith('Parcoursup'));
    const dap = result.routes.find((route) => route.name.startsWith('DAP'));
    expect(parcoursup!.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-03-11',
      '2027-04-01',
    ]);
    expect(dap!.deadlines.map((deadline) => deadline.date)).toEqual([
      '2026-12-15',
      '2027-04-30',
      '2027-05-31',
    ]);
    expect(parcoursup!.url).toContain('parcoursup.gouv.fr');
    expect(dap!.url).toContain('enseignementsup-recherche.gouv.fr');
  });

  it('resolves 2027 from today 2026-11-30 and hides past Parcoursup steps', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
      { today: '2026-11-30' },
    );
    const dates = result.routes.flatMap((route) =>
      route.deadlines.map((deadline) => deadline.date),
    );
    expect(dates).toContain('2026-12-15');
    expect(dates).toContain('2027-03-11');
    expect(dates.every((date) => date >= '2026-11-30')).toBe(true);
  });

  it('cites €877.50/month and the previous €615 threshold', () => {
    const result = evaluateFrance(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.visa.value.fundsProof).toEqual({
      amount: 877.5,
      currency: 'EUR',
      period: 'month',
    });
    expect(result.visa.reason).toContain('615');
    expect(result.visa.citation?.url).toContain('diplomatie.gouv.fr');
  });

  it('states explicitly that France has no national English floor', () => {
    const result = evaluateFrance(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('no national English floor');
    expect(result.languageFloor.reason).toContain('B2');
  });
});

describe('French dispatcher and citations', () => {
  it('answers for FR codes and aliases', () => {
    for (const code of ['FR', 'FRA', 'France']) {
      expect(evaluateCountryRules(code, student({ nationalities: ['CO'] }))?.country).toBe('FR');
    }
  });

  it('stays null for countries without rules', () => {
    expect(evaluateCountryRules('ES', student())).toBeNull();
  });

  it('gives every verdict a citation and every route a URL', () => {
    const result = evaluateFrance(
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

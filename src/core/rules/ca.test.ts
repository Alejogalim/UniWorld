import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCanada, evaluateCountryRules } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Riley',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const ONTARIO_DIPLOMA = {
  kind: 'NATIONAL' as const,
  country: 'CA',
  name: 'Ontario Secondary School Diploma',
};
const INDIAN_CBSE = { kind: 'NATIONAL' as const, country: 'IN', name: 'CBSE Class XII' };

describe('Canadian fee class', () => {
  it('gives a Canadian citizen home status but no default fee, because provinces set it', () => {
    const result = evaluateCanada(student({ nationalities: ['CA'] }));
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('3,118');
    expect(result.feeStatus.citation?.url).toContain('univcan.ca');
  });

  it('charges a non-Canadian the international rate and quotes the 2026 average', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.feeStatus.reason).toContain('41,746');
    expect(result.defaultFee.value).toBeNull();
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateCanada(student());
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
  });
});

describe('Canadian recognition', () => {
  it('treats a Canadian provincial diploma as direct entry', () => {
    const result = evaluateCanada(student({ nationalities: ['CA'], diploma: ONTARIO_DIPLOMA }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('OUAC');
  });

  it('treats the IB Diploma as accepted with institutional credit rules', () => {
    const result = evaluateCanada(
      student({ nationalities: ['IN'], diploma: { kind: 'IB', country: 'IN' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('transfer-credit');
  });

  it('sends a foreign diploma to the university and an ECA', () => {
    const result = evaluateCanada(
      student({ nationalities: ['IN'], diploma: INDIAN_CBSE }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('WES');
    expect(result.recognition.reason).toContain('IQAS');
  });

  it('does not claim a US high school diploma is equivalent on its own', () => {
    const result = evaluateCanada(
      student({ nationalities: ['US'], diploma: { kind: 'US_HSD', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('WES');
  });

  it('asks for the diploma when it is missing', () => {
    const result = evaluateCanada(student({ nationalities: ['CA'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Canadian route, visa and language floor', () => {
  it('publishes the OUAC Group A deadline and the 105/direct routes', () => {
    const result = evaluateCanada(
      student({ nationalities: ['IN'], intakeYear: 2027 }),
      { today: '2026-11-30' },
    );
    expect(result.routes[0]?.name).toContain('OUAC 101');
    expect(result.routes[0]?.deadlines).toEqual([
      {
        intake: '2027-autumn',
        label: 'OUAC 101 / Group A (Ontario high school): application deadline',
        date: '2027-01-15',
      },
    ]);
    expect(result.routes[1]?.name).toContain('105');
    expect(result.routes[2]?.name).toContain('Direct');
  });

  it('exempts Canadian citizens and permanent residents from the study permit', () => {
    const result = evaluateCanada(student({ nationalities: ['CA'] }));
    expect(result.visa.value.required).toBe(false);
  });

  it('requires a study permit, the PAL/TAL and CAD 23,448 outside Quebec', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({ amount: 23448, currency: 'CAD', period: 'year' });
    expect(result.visa.reason).toContain('PAL/TAL');
    expect(result.visa.reason).toContain('CAD 150');
    expect(result.visa.reason).toContain('CAD 85');
  });

  it('switches to the Quebec CAQ amount and the French-language note', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }), { province: 'Quebec' });
    expect(result.visa.value.fundsProof).toEqual({ amount: 24617, currency: 'CAD', period: 'year' });
    expect(result.visa.reason).toContain('CAQ');
    expect(result.languageFloor.reason).toContain('French');
    expect(result.languageFloor.citation?.url).toContain('quebec.ca');
  });

  it('reads Quebec from the shared region field too', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }), { region: 'Québec' });
    expect(result.visa.value.fundsProof?.amount).toBe(24617);
  });

  it('states the institution-set language rule when not in Quebec', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('institution');
    expect(result.languageFloor.citation?.url).toContain('canada.ca');
  });
});

describe('Canadian dispatch and citations', () => {
  it('dispatches the Canadian country names', () => {
    for (const name of ['CA', 'can', 'Canada']) {
      expect(evaluateCountryRules(name, student({ nationalities: ['CA'] }))?.country).toBe('CA');
    }
  });

  it('cites a source for every verdict and explains every null', () => {
    const result = evaluateCanada(student({ nationalities: ['IN'] }));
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

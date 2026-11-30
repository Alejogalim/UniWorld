import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateSpain } from './index';
import { SPAIN_COMMUNITIES } from './es';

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
const GERMAN_DIPLOMA = { kind: 'NATIONAL' as const, country: 'DE', name: 'Abitur' };

describe('Spanish fees', () => {
  it('charges the regional public price per credit to EU/EEA/CH nationals', () => {
    for (const nationality of ['DE', 'FR', 'CH']) {
      const result = evaluateSpain(
        student({ nationalities: [nationality], diploma: COLOMBIAN_DIPLOMA }),
        { region: 'Comunitat Valenciana' },
      );
      expect(result.feeStatus.value).toBe('eu');
      expect(result.defaultFee.value).toEqual({ amount: 12.79, currency: 'EUR', period: 'credit' });
      expect(result.visa.value.required).toBe(false);
      expect(result.feeStatus.reason).toContain('18');
    }
  });

  it('charges Spanish nationals the same regional price', () => {
    const result = evaluateSpain(
      student({ nationalities: ['ES'], diploma: { kind: 'NATIONAL', country: 'ES', name: 'Bachillerato' } }),
      { region: 'ES-MD' },
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 16.92, currency: 'EUR', period: 'credit' });
    expect(result.defaultFee.reason).toContain('20.68');
  });

  it('doubles the price for non-resident non-EU students in the Comunitat Valenciana', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'Valencia' },
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 25.58, currency: 'EUR', period: 'credit' });
    expect(result.feeStatus.reason).toContain('double');
    expect(result.feeStatus.reason).toContain('Decreto 101/2024');
    expect(result.feeStatus.reason).toContain('residence permit does not count');
    expect(result.feeStatus.citation?.url).toContain('dogv.gva.es');
  });

  it('does not apply a multiplier where we hold no verified surcharge', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'Madrid' },
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 16.92, currency: 'EUR', period: 'credit' });
    expect(result.feeStatus.reason).toContain('no verified non-EU surcharge');
  });

  it('gives the national range and no amount when the community is unknown', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('no national tuition');
    expect(result.feeStatus.reason).toContain('€8.63');
    expect(result.feeStatus.reason).toContain('€22.68');
  });

  it('leaves private universities without a default', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'Comunitat Valenciana', institution: 'private' },
    );
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('Private');
  });

  it('leaves fees and visa unknown without nationality', () => {
    const result = evaluateSpain(student({ diploma: COLOMBIAN_DIPLOMA }), { region: 'Madrid' });
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Spanish recognition', () => {
  it('sends the IB to the UNEDasiss accreditation route', () => {
    const result = evaluateSpain(student({ nationalities: ['CO'], diploma: IB_DIPLOMA }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('UNEDasiss');
    expect(result.recognition.reason).toContain('Calificación de Acceso');
    expect(result.recognition.citation?.url).toContain('unedasiss.uned.es');
  });

  it('treats the European Baccalaureate like the IB group', () => {
    const result = evaluateSpain(
      student({ nationalities: ['DE'], diploma: { kind: 'EUROPEAN_BAC', country: 'BE' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('European Baccalaureate');
  });

  it('accepts a Colombian Bachiller through the reciprocity group', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('homologación');
    expect(result.recognition.reason).toContain('CO');
  });

  it('accepts UK A-levels through the accreditation group', () => {
    const result = evaluateSpain(
      student({ nationalities: ['GB'], diploma: { kind: 'A_LEVELS', country: 'GB' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('A-levels');
    expect(result.recognition.reason).not.toContain('outside the UNEDasiss reciprocity group');
  });

  it('accepts a Spanish Bachillerato through the PAU', () => {
    const result = evaluateSpain(
      student({ nationalities: ['ES'], diploma: { kind: 'NATIONAL', country: 'ES', name: 'Bachillerato' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('PAU');
  });

  it('requires homologación outside the reciprocity group', () => {
    const result = evaluateSpain(
      student({ nationalities: ['US'], diploma: { kind: 'US_HSD', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('homologación');
    expect(result.recognition.reason).toContain('Ministry of Education');
    expect(result.recognition.citation?.url).toContain('unedasiss');
  });

  it('asks for the diploma when missing', () => {
    const result = evaluateSpain(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Spanish routes and language', () => {
  it('generates the published 2026 cycle', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2026 }),
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toContain('2026-02-04');
    expect(dates).toContain('2026-04-28');
    expect(dates).toContain('2026-07-07');
    expect(dates).toContain('2026-12-01');
    expect(result.routes.map((route) => route.url).every((url) => url.includes('unedasiss'))).toBe(true);
  });

  it('keeps only the recurring accreditation window for 2027, with no invented July date', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA, intakeYear: 2027 }),
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toContain('2027-02-04');
    expect(dates).toContain('2027-12-01');
    expect(dates).not.toContain('2027-07-07');
  });

  it('resolves the next intake from 2026-11-30 and hides past steps', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: IB_DIPLOMA }),
      { today: '2026-11-30' },
    );
    const dates = result.routes.flatMap((route) => route.deadlines.map((deadline) => deadline.date));
    expect(dates).toEqual(['2027-02-04', '2027-12-01']);
    expect(dates.every((date) => date >= '2026-11-30')).toBe(true);
  });

  it('cites €600/month from the IPREM and the two-month lead time', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(result.visa.value.fundsProof).toEqual({
      amount: 600,
      currency: 'EUR',
      period: 'month',
    });
    expect(result.visa.reason).toContain('IPREM');
    expect(result.visa.reason).toContain('two months');
    expect(result.visa.citation?.url).toContain('exteriores.gob.es');
  });

  it('flags B2 Spanish only when nationality and education system are both non-Spanish-speaking', () => {
    const german = evaluateSpain(
      student({ nationalities: ['DE'], diploma: GERMAN_DIPLOMA }),
    );
    expect(german.languageFloor.value).toContain('B2 Spanish');
    expect(german.languageFloor.reason).toContain('institutional rule');
    expect(german.languageFloor.citation?.url).toContain('ucm.es');

    const colombian = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
    );
    expect(colombian.languageFloor.value).toBeNull();
    expect(colombian.languageFloor.reason).toContain('Spanish-speaking');
  });

  it('exempts a Spanish-speaking nationality even from a foreign system', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: { kind: 'IB', country: 'US' } }),
    );
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('nationality of a Spanish-speaking country');
  });

  it('exempts a Spanish-speaking education system even for a foreign national', () => {
    const result = evaluateSpain(
      student({
        nationalities: ['DE'],
        diploma: { kind: 'NATIONAL', country: 'MX', name: 'Bachillerato General' },
      }),
    );
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason).toContain('Spanish-speaking education system');
  });

  it('asks for the diploma or the nationality when it cannot decide', () => {
    const noDiploma = evaluateSpain(student({ nationalities: ['DE'] }));
    expect(noDiploma.languageFloor.value).toBeNull();
    expect(noDiploma.languageFloor.needs).toContain('diploma');

    const noNationality = evaluateSpain(student({ diploma: GERMAN_DIPLOMA }));
    expect(noNationality.languageFloor.value).toBeNull();
    expect(noNationality.languageFloor.needs).toContain('nationalities');

    const neither = evaluateSpain(student());
    expect(neither.languageFloor.needs).toEqual(['diploma', 'nationalities']);
  });
});

describe('Spanish dispatcher and citations', () => {
  it('answers for ES codes and aliases', () => {
    for (const code of ['ES', 'ESP', 'Spain', 'España']) {
      expect(evaluateCountryRules(code, student({ nationalities: ['CO'] }))?.country).toBe('ES');
    }
  });

  it('passes the region through the dispatcher', () => {
    const result = evaluateCountryRules(
      'ES',
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'ES-VC' },
    );
    expect(result?.defaultFee.value).toEqual({ amount: 25.58, currency: 'EUR', period: 'credit' });
  });

  it('holds the 17 regional price tables from the ministry compilation', () => {
    expect(SPAIN_COMMUNITIES).toHaveLength(17);
    for (const community of SPAIN_COMMUNITIES) {
      expect(community.code).toMatch(/^ES-[A-Z]{2}$/);
      expect(community.credit[0]).toBeGreaterThan(0);
      expect(community.credit[1]).toBeGreaterThanOrEqual(community.credit[0]);
    }
    const valenciana = SPAIN_COMMUNITIES.find((community) => community.code === 'ES-VC');
    expect(valenciana?.credit).toEqual([12.79, 18]);
  });

  it('gives every verdict a citation and every route a URL', () => {
    const result = evaluateSpain(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }),
      { region: 'Galicia' },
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

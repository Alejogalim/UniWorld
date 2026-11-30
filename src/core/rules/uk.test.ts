import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateUnitedKingdom } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Sam',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const A_LEVELS = { kind: 'A_LEVELS' as const, country: 'GB' };
const FRENCH_BAC = { kind: 'NATIONAL' as const, country: 'FR', name: 'Baccalauréat général' };

describe('UK fee status', () => {
  it('gives a British resident with four years in the UK home status at the England cap', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4, diploma: A_LEVELS }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 9790, currency: 'GBP', period: 'year' });
    expect(result.defaultFee.reason).toContain('2026/27');
  });

  it('treats Irish citizens as settled', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['IE'], residence: 'GB', residenceYears: 4 }),
    );
    expect(result.feeStatus.value).toBe('home');
  });

  it('charges the overseas rate with only two years of UK residence', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 2 }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('three years');
  });

  it('refuses to guess EU/EEA fee status without EU Settlement Scheme status', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'GB', residenceYears: 4, diploma: FRENCH_BAC }),
    );
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.reason).toContain('EU Settlement Scheme');
    expect(result.feeStatus.needs).toBeUndefined();
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('9,790');
  });

  it('charges a German national living in Germany the overseas rate and requires a visa', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['DE'], residence: 'DE' }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.visa.value.required).toBe(true);
    expect(result.languageFloor.value).toBe('CEFR B2');
  });

  it('charges an EU national with two years in the UK the overseas rate', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'GB', residenceYears: 2 }),
    );
    expect(result.feeStatus.value).toBe('international');
  });

  it('refuses to guess non-EU settlement with three or more years', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['NG'], residence: 'GB', residenceYears: 5 }),
    );
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.reason).toContain('indefinite leave to remain');
  });

  it('keeps a UK national in the EEA on home status under the temporary Brexit offer', () => {
    const result = evaluateUnitedKingdom(
      student({
        nationalities: ['GB'],
        residence: 'NL',
        residenceYears: 5,
        intakeYear: 2027,
      }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.feeStatus.reason).toContain('31 December 2020');
  });

  it('asks for the years abroad before applying the temporary Brexit offer', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'NL', intakeYear: 2027 }),
    );
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('residenceYears');
  });

  it('drops that offer for a course starting in 2029', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'NL', residenceYears: 5, intakeYear: 2029 }),
    );
    expect(result.feeStatus.value).toBe('international');
  });

  it('asks for residence and its length instead of assuming', () => {
    const noResidence = evaluateUnitedKingdom(student({ nationalities: ['GB'] }));
    expect(noResidence.feeStatus.value).toBe('unknown');
    expect(noResidence.feeStatus.needs).toContain('residence');

    const noYears = evaluateUnitedKingdom(student({ nationalities: ['GB'], residence: 'GB' }));
    expect(noYears.feeStatus.value).toBe('unknown');
    expect(noYears.feeStatus.needs).toContain('residenceYears');
  });

  it('asks for nationality first', () => {
    const result = evaluateUnitedKingdom(student({ residence: 'GB', residenceYears: 4 }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toEqual(['nationalities', 'residence']);
    expect(result.visa.value.required).toBeNull();
  });

  it('uses the devolved caps and rates for the given region', () => {
    const scotland = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4 }),
      { region: 'Scotland' },
    );
    expect(scotland.defaultFee.value).toEqual({ amount: 9790, currency: 'GBP', period: 'year' });
    expect(scotland.defaultFee.reason).toContain('1,820');
    expect(scotland.defaultFee.reason).toContain('rest-of-UK');

    const ni = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4 }),
      { region: 'Northern Ireland' },
    );
    expect(ni.defaultFee.reason).toContain('4,985');

    const wales = evaluateUnitedKingdom(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4 }),
      { region: 'Wales' },
    );
    expect(wales.defaultFee.value).toEqual({ amount: 9790, currency: 'GBP', period: 'year' });
    expect(wales.defaultFee.citation?.url).toContain('cbp-10705');
    expect(wales.feeStatus.citation?.url).toContain('cbp-10705');
  });
});

describe('UK recognition and route', () => {
  it('treats A levels and the IB as direct entry', () => {
    expect(
      evaluateUnitedKingdom(student({ nationalities: ['GB'], diploma: A_LEVELS })).recognition
        .value,
    ).toBe('direct');
    expect(
      evaluateUnitedKingdom(student({ nationalities: ['GB'], diploma: { kind: 'IB', country: 'GB' } }))
        .recognition.value,
    ).toBe('direct');
  });

  it('leaves a foreign national diploma to the provider and UK ENIC', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], diploma: FRENCH_BAC }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.citation?.url).toContain('enic.org.uk');
    expect(result.recognition.reason).toContain('UK ENIC');
  });

  it('publishes the UCAS 2027 deadlines', () => {
    const result = evaluateUnitedKingdom(student({ nationalities: ['GB'], intakeYear: 2027 }));
    expect(result.routes[0]?.name).toContain('UCAS');
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2026-10-15',
      '2027-01-13',
      '2027-06-30',
    ]);
    expect(result.routes[0]?.deadlines[1]?.label).toContain('equal consideration');
  });

  it('drops past deadlines when no intake year is given', () => {
    const result = evaluateUnitedKingdom(student({ nationalities: ['GB'] }), {
      today: '2026-11-30',
    });
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-01-13',
      '2027-06-30',
    ]);
  });
});

describe('UK visa and language floor', () => {
  it('exempts British and Irish citizens from the Student visa', () => {
    expect(
      evaluateUnitedKingdom(student({ nationalities: ['GB'] })).visa.value.required,
    ).toBe(false);
    expect(
      evaluateUnitedKingdom(student({ nationalities: ['IE'] })).visa.value.required,
    ).toBe(false);
  });

  it('does not assume a Student visa for someone already living in the UK', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'GB', residenceYears: 4 }),
    );
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.value.fundsProof).toBeUndefined();
    expect(result.visa.reason).toContain('immigration-status field');
  });

  it('quotes the maintenance requirement outside and inside London', () => {
    const outside = evaluateUnitedKingdom(student({ nationalities: ['FR'], residence: 'FR' }));
    expect(outside.visa.value.required).toBe(true);
    expect(outside.visa.value.fundsProof).toEqual({
      amount: 1203,
      currency: 'GBP',
      period: 'month',
    });

    const london = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'FR' }),
      { region: 'London' },
    );
    expect(london.visa.value.fundsProof).toEqual({
      amount: 1570,
      currency: 'GBP',
      period: 'month',
    });
  });

  it('exempts the GOV.UK nationality list from proving English and keeps B2 for others', () => {
    expect(evaluateUnitedKingdom(student({ nationalities: ['US'] })).languageFloor.value).toBeNull();
    expect(evaluateUnitedKingdom(student({ nationalities: ['US'] })).languageFloor.reason).toContain(
      'GOV.UK list',
    );
    expect(
      evaluateUnitedKingdom(student({ nationalities: ['KY'] })).languageFloor.value,
    ).toBeNull();
    const french = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'FR' }),
    );
    expect(french.languageFloor.value).toBe('CEFR B2');
    expect(french.languageFloor.citation?.url).toContain('gov.uk/student-visa/knowledge-of-english');
  });
});

describe('UK dispatch and citations', () => {
  it('maps a nation name onto the UK rules with that region', () => {
    const result = evaluateCountryRules(
      'Scotland',
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4 }),
    );
    expect(result?.country).toBe('GB');
    expect(result?.defaultFee.reason).toContain('1,820');
  });

  it('dispatches the UK country names', () => {
    for (const name of ['GB', 'uk', 'United Kingdom', 'England']) {
      expect(evaluateCountryRules(name, student({ nationalities: ['GB'] }))?.country).toBe('GB');
    }
  });

  it('cites a source for every verdict and explains every null', () => {
    const result = evaluateUnitedKingdom(
      student({ nationalities: ['FR'], residence: 'GB', residenceYears: 4 }),
    );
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

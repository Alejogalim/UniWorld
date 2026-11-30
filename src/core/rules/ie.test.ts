import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateIreland } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Niamh',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const LEAVING_CERT = { kind: 'NATIONAL' as const, country: 'IE', name: 'Leaving Certificate' };

describe('Irish free fees', () => {
  it('exempts an Irish national with the residence test met and quotes the €2,350 contribution', () => {
    const result = evaluateIreland(
      student({ nationalities: ['IE'], residence: 'IE', residenceYears: 12, diploma: LEAVING_CERT }),
    );
    expect(result.feeStatus.value).toBe('exempt');
    expect(result.defaultFee.value).toEqual({ amount: 2350, currency: 'EUR', period: 'year' });
    expect(result.defaultFee.reason).toContain('2,500');
    expect(result.defaultFee.reason).toContain('Budget 2027');
  });

  it('counts German nationals and German residence', () => {
    const result = evaluateIreland(
      student({ nationalities: ['DE'], residence: 'DE', residenceYears: 3 }),
    );
    expect(result.feeStatus.value).toBe('exempt');
  });

  it('counts UK nationals and UK residence', () => {
    const result = evaluateIreland(
      student({ nationalities: ['GB'], residence: 'GB', residenceYears: 4 }),
    );
    expect(result.feeStatus.value).toBe('exempt');
  });

  it('counts three years in the EU/EEA or Switzerland', () => {
    const result = evaluateIreland(
      student({ nationalities: ['FR'], residence: 'FR', residenceYears: 3 }),
    );
    expect(result.feeStatus.value).toBe('exempt');
  });

  it('falls to the institution’s EU rate when the residence test fails', () => {
    const result = evaluateIreland(
      student({ nationalities: ['FR'], residence: 'FR', residenceYears: 2 }),
    );
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('three of the five years');
  });

  it('names a residence outside the EEA/CH/UK when the residence test fails', () => {
    const result = evaluateIreland(
      student({ nationalities: ['FR'], residence: 'US', residenceYears: 10 }),
    );
    expect(result.feeStatus.value).toBe('eu');
    expect(result.feeStatus.reason).toContain('outside the EU/EEA');
  });

  it('charges non-EEA nationals the non-EU rate even after years in Ireland', () => {
    const result = evaluateIreland(
      student({ nationalities: ['CO'], residence: 'IE', residenceYears: 6 }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('naturalising');
  });

  it('closes free fees for a second undergraduate course', () => {
    const result = evaluateIreland(
      student({
        nationalities: ['IE'],
        residence: 'IE',
        residenceYears: 12,
        priorDegree: true,
      }),
    );
    expect(result.feeStatus.value).toBe('eu');
    expect(result.feeStatus.reason).toContain('Level 6 or Level 7');
  });

  it('does not award free fees at a private college', () => {
    const result = evaluateIreland(
      student({ nationalities: ['IE'], residence: 'IE', residenceYears: 12 }),
      { institution: 'private' },
    );
    expect(result.feeStatus.value).toBe('eu');
    expect(result.feeStatus.reason).toContain('private colleges');
  });

  it('asks for nationality, residence and residence years in turn', () => {
    const noNationality = evaluateIreland(student({ residence: 'IE', residenceYears: 12 }));
    expect(noNationality.feeStatus.value).toBe('unknown');
    expect(noNationality.feeStatus.needs).toContain('nationalities');

    const noResidence = evaluateIreland(student({ nationalities: ['IE'] }));
    expect(noResidence.feeStatus.value).toBe('unknown');
    expect(noResidence.feeStatus.needs).toContain('residence');

    const noYears = evaluateIreland(student({ nationalities: ['IE'], residence: 'IE' }));
    expect(noYears.feeStatus.value).toBe('unknown');
    expect(noYears.feeStatus.needs).toContain('residenceYears');
    expect(noYears.defaultFee.value).toBeNull();
  });
});

describe('Irish recognition', () => {
  it('treats the Leaving Certificate as direct entry', () => {
    const result = evaluateIreland(student({ nationalities: ['IE'], diploma: LEAVING_CERT }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.citation?.url).toContain('cao.ie');
  });

  it('treats the IB as an accepted CAO route assessed by the institutions', () => {
    const result = evaluateIreland(
      student({ nationalities: ['ES'], diploma: { kind: 'IB', country: 'ES' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('institutions — not CAO');
  });

  it('treats A levels as direct via the CAO points scheme', () => {
    const result = evaluateIreland(
      student({ nationalities: ['GB'], diploma: { kind: 'A_LEVELS', country: 'GB' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('bonus points');
  });

  it('sends a US High School Diploma to the institutions without claiming equivalence', () => {
    const result = evaluateIreland(
      student({ nationalities: ['US'], diploma: { kind: 'US_HSD', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('other school leaving');
  });

  it('points an unlisted foreign diploma at NARIC Ireland', () => {
    const result = evaluateIreland(
      student({
        nationalities: ['VN'],
        diploma: { kind: 'NATIONAL', country: 'VN', name: 'Bằng Tốt nghiệp THPT' },
      }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('NARIC Ireland');
    expect(result.recognition.citation?.url).toContain('qqi.ie');
  });
});

describe('Irish route, visa and language floor', () => {
  it('publishes the CAO 2027 timetable', () => {
    const result = evaluateIreland(student({ nationalities: ['IE'], intakeYear: 2027 }));
    expect(result.routes[0]?.name).toContain('CAO');
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2026-11-05',
      '2027-01-20',
      '2027-02-01',
      '2027-05-01',
      '2027-07-01',
    ]);
    expect(result.routes[0]?.deadlines[2]?.label).toContain('€50');
  });

  it('drops the dates that already passed', () => {
    const result = evaluateIreland(student({ nationalities: ['IE'] }), { today: '2026-11-30' });
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-01-20',
      '2027-02-01',
      '2027-05-01',
      '2027-07-01',
    ]);
  });

  it('exempts EU/EEA, Swiss and UK nationals from the study visa', () => {
    expect(evaluateIreland(student({ nationalities: ['IE'] })).visa.value.required).toBe(false);
    expect(evaluateIreland(student({ nationalities: ['GB'] })).visa.value.required).toBe(false);
    expect(evaluateIreland(student({ nationalities: ['FR'] })).visa.value.required).toBe(false);
  });

  it('requires a visa and Stamp 2 registration for non-EEA nationals', () => {
    const result = evaluateIreland(student({ nationalities: ['CO'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toBeUndefined();
    expect(result.visa.reason).toContain('Stamp 2');
    expect(result.visa.citation?.url).toContain('irishimmigration.ie');
  });

  it('states the visa language floor, not the college requirement', () => {
    const result = evaluateIreland(student({ nationalities: ['CO'] }));
    expect(result.languageFloor.value).toBe('IELTS Academic 5.0');
    expect(result.languageFloor.reason).toContain('visa floor only');
    expect(result.languageFloor.reason).toContain('Duolingo 75');
    expect(result.languageFloor.citation?.url).toContain('irishimmigration.ie');
  });
});

describe('Irish dispatch and citations', () => {
  it('dispatches the Irish country names', () => {
    for (const name of ['IE', 'irl', 'Ireland', 'Eire']) {
      expect(evaluateCountryRules(name, student({ nationalities: ['IE'] }))?.country).toBe('IE');
    }
  });

  it('cites a source for every verdict and explains every null', () => {
    const result = evaluateIreland(
      student({ nationalities: ['FR'], residence: 'FR', residenceYears: 2 }),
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

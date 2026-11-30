import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateNetherlands } from './index';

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

const IB = { kind: 'IB' as const, country: 'NL' };
const SPANISH = { kind: 'NATIONAL' as const, country: 'ES', name: 'Título de Bachiller' };

describe('Dutch fees', () => {
  it('gives EU nationals the statutory fee of €2,694 for 2026/27', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'], diploma: SPANISH }));
    expect(result.feeStatus.value).toBe('statutory');
    expect(result.defaultFee.value).toEqual({ amount: 2694, currency: 'EUR', period: 'year' });
    expect(result.feeStatus.reason).toContain('statutory');
    expect(result.defaultFee.reason).toContain('2026/27');
  });

  it('gives Dutch nationals the same statutory fee', () => {
    const result = evaluateNetherlands(
      student({ nationalities: ['NL'], diploma: { kind: 'NATIONAL', country: 'NL', name: 'VWO' } }),
    );
    expect(result.feeStatus.value).toBe('statutory');
    expect(result.defaultFee.value).toEqual({ amount: 2694, currency: 'EUR', period: 'year' });
  });

  it('treats German nationals as statutory-fee students', () => {
    const result = evaluateNetherlands(student({ nationalities: ['DE'] }));
    expect(result.feeStatus.value).toBe('statutory');
    expect(result.defaultFee.value).toEqual({ amount: 2694, currency: 'EUR', period: 'year' });
  });

  it('treats Surinamese nationals as statutory-fee students', () => {
    const result = evaluateNetherlands(student({ nationalities: ['SR'] }));
    expect(result.feeStatus.value).toBe('statutory');
  });

  it('charges non-EU students the institutional rate with no national default', () => {
    const result = evaluateNetherlands(
      student({
        nationalities: ['CO'],
        diploma: { kind: 'NATIONAL', country: 'CO', name: 'Bachiller Académico' },
      }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('residence-permit field');
  });

  it('closes the statutory fee for a prior publicly funded degree', () => {
    const result = evaluateNetherlands(
      student({ nationalities: ['ES'], priorDegree: true, diploma: SPANISH }),
    );
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.feeStatus.reason).toContain('healthcare or education');
  });

  it('flags the prior-degree assumption when the profile does not record it', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'], diploma: SPANISH }));
    expect(result.feeStatus.reason).toContain('does not record a prior degree');
  });

  it('leaves fees unknown and asks for nationality when the profile has none', () => {
    const result = evaluateNetherlands(student({ diploma: SPANISH }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason.length).toBeGreaterThan(0);
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Dutch recognition', () => {
  it('treats the IB Diploma as VWO-equivalent, with subject rules at the programme', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'], diploma: IB }));
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('VWO');
    expect(result.recognition.reason).toContain('subject requirements');
  });

  it('treats three A levels plus GCSEs as VWO-equivalent', () => {
    const result = evaluateNetherlands(
      student({ nationalities: ['GB'], diploma: { kind: 'A_LEVELS', country: 'GB' } }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.citation?.url).toContain('united-kingdom');
  });

  it('does not claim a US High School Diploma is VWO-equivalent', () => {
    const result = evaluateNetherlands(
      student({ nationalities: ['US'], diploma: { kind: 'US_HSD', country: 'US' } }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('HAVO');
  });

  it('reads a Dutch VWO diploma as direct and a HAVO as below VWO', () => {
    const vwo = evaluateNetherlands(
      student({ nationalities: ['NL'], diploma: { kind: 'NATIONAL', country: 'NL', name: 'VWO' } }),
    );
    expect(vwo.recognition.value).toBe('direct');
    const havo = evaluateNetherlands(
      student({
        nationalities: ['NL'],
        diploma: { kind: 'NATIONAL', country: 'NL', name: 'HAVO' },
      }),
    );
    expect(havo.recognition.value).toBe('unknown');
    expect(havo.recognition.reason).toContain('NLQF level 4');
  });

  it('sends an unlisted foreign diploma to the institution with a citation', () => {
    const result = evaluateNetherlands(
      student({
        nationalities: ['VN'],
        diploma: { kind: 'NATIONAL', country: 'VN', name: 'Bằng Tốt nghiệp THPT' },
      }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.citation?.url).toContain('nuffic.nl');
    expect(result.recognition.reason).toContain('Nuffic');
  });

  it('asks for the diploma when it is missing', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });
});

describe('Dutch routes and visa', () => {
  it('publishes the Studielink numerus fixus and 1 May deadlines for the intake year', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'], intakeYear: 2027 }));
    const [route] = result.routes;
    expect(route?.name).toBe('Studielink');
    expect(route?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-01-15',
      '2027-05-01',
    ]);
    expect(route?.deadlines[0]?.label).toContain('numerus fixus');
    expect(route?.deadlines[1]?.label).toContain('other bachelor programmes');
  });

  it('moves to the next cycle once this year’s 1 May deadline has passed', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'] }), {
      today: '2026-11-30',
    });
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-01-15',
      '2027-05-01',
    ]);
  });

  it('exempts EU/EEA nationals from the MVV and residence permit', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'] }));
    expect(result.visa.value.required).toBe(false);
  });

  it('requires the MVV plus residence permit and quotes the IND study norm for non-EU students', () => {
    const result = evaluateNetherlands(student({ nationalities: ['CO'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({
      amount: 1130.77,
      currency: 'EUR',
      period: 'month',
    });
    expect(result.visa.citation?.url).toContain('ind.nl');
    expect(result.visa.reason).toContain('MVV');
  });

  it('states that the Netherlands sets no national language floor', () => {
    const result = evaluateNetherlands(student({ nationalities: ['ES'] }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.citation?.url).toContain('studyinnl.org');
    expect(result.languageFloor.reason).toContain('no national language floor');
  });
});

describe('Dutch dispatch and citations', () => {
  it('dispatches NL country names', () => {
    for (const name of ['NL', 'nld', 'Netherlands', 'Holland']) {
      const result = evaluateCountryRules(name, student({ nationalities: ['ES'] }));
      expect(result?.country).toBe('NL');
    }
  });

  it('returns null for a country without rules', () => {
    expect(evaluateCountryRules('JP', student({ nationalities: ['JP'] }))).toBeNull();
  });

  it('cites an HTTPS source for every verdict and explains every null', () => {
    const result = evaluateNetherlands(
      student({
        nationalities: ['CO'],
        diploma: { kind: 'NATIONAL', country: 'CO', name: 'Bachiller Académico' },
      }),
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
      if (verdict.value === null) expect(verdict.reason.length).toBeGreaterThan(20);
    }
  });
});

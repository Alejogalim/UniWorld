import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateAustria, evaluateCountryRules } from './index';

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

describe('Austrian fees', () => {
  it('gives EU/EEA students €0 tuition within the standard period plus the ÖH fee', () => {
    const result = evaluateAustria(student({ nationalities: ['ES'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'semester' });
    expect(result.feeStatus.reason).toContain('tolerance semesters');
    expect(result.defaultFee.reason).toContain('ÖH');
  });

  it('charges third-country students €726.72 per semester', () => {
    const result = evaluateAustria(student({ nationalities: ['CO'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 726.72, currency: 'EUR', period: 'semester' });
    expect(result.feeStatus.reason).toContain('726.72');
  });

  it('leaves fees unknown and asks for nationality when the profile has none', () => {
    const result = evaluateAustria(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Austrian routes, visa and language', () => {
  it('publishes the 5 September and 5 February admission periods', () => {
    const result = evaluateAustria(student({ nationalities: ['ES'], intakeYear: 2027 }));
    const [route] = result.routes;
    expect(route?.name).toContain('no national portal');
    expect(route?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-09-05',
      '2028-02-05',
    ]);
  });

  it('keeps EU/EEA students out of the residence permit and quotes the 2026 funds for others', () => {
    expect(evaluateAustria(student({ nationalities: ['DE'] })).visa.value.required).toBe(false);
    const third = evaluateAustria(student({ nationalities: ['NG'] }));
    expect(third.visa.value.required).toBe(true);
    expect(third.visa.value.fundsProof).toEqual({ amount: 722.58, currency: 'EUR', period: 'month' });
    expect(third.visa.reason).toContain('1,308.39');
  });

  it('states the German requirement and the supplementary exam', () => {
    const result = evaluateAustria(student({ nationalities: ['CO'] }));
    expect(result.languageFloor.value).toContain('Ergänzungsprüfung');
    expect(result.languageFloor.citation?.url).toContain('oesterreich.gv.at');
  });

  it('dispatches on the country name', () => {
    const profile = student({ nationalities: ['ES'] });
    expect(evaluateCountryRules('AT', profile)?.country).toBe('AT');
    expect(evaluateCountryRules('Österreich', profile)?.country).toBe('AT');
  });
});

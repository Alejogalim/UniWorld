import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateNorway } from './index';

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

describe('Norwegian fees', () => {
  it('keeps public institutions free for EU/EEA students', () => {
    const result = evaluateNorway(student({ nationalities: ['DE'] }));
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'NOK', period: 'year' });
    expect(result.visa.value.required).toBe(false);
  });

  it('charges non-EU/EEA students institution-set tuition', () => {
    const result = evaluateNorway(student({ nationalities: ['BR'] }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason).toContain('no national amount');
  });

  it('asks for nationality when the profile has none', () => {
    const result = evaluateNorway(student({}));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });
});

describe('Norwegian permit, deadlines and language', () => {
  it('quotes the 2026-27 living cost of NOK 15,488 per month', () => {
    const result = evaluateNorway(student({ nationalities: ['CN'] }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({ amount: 15488, currency: 'NOK', period: 'month' });
    expect(result.visa.reason).toContain('170,368');
  });

  it('publishes the Samordna Opptak deadlines', () => {
    const result = evaluateNorway(student({ nationalities: ['DE'], intakeYear: 2027 }), {
      today: '2026-11-30',
    });
    expect(result.routes[0]?.name).toBe('Samordna Opptak');
    expect(result.routes[0]?.deadlines.map((deadline) => deadline.date)).toEqual([
      '2027-04-15',
      '2027-07-20',
    ]);
  });

  it('reports the GSU list and the Nordic-language requirement', () => {
    const result = evaluateNorway(student({ nationalities: ['IN'], diploma: { kind: 'NATIONAL', country: 'IN', name: 'CBSE' } }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.reason).toContain('GSU');
    expect(result.languageFloor.value).toContain('Nordic');
  });

  it('dispatches on the country code', () => {
    expect(evaluateCountryRules('NO', student({ nationalities: ['DE'] }))?.country).toBe('NO');
  });
});

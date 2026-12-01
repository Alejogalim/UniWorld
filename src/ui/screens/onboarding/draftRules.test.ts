import { describe, expect, it } from 'bun:test';
import type { OnboardingDraft } from './useOnboardingDraft';
import {
  aiKeyMissing,
  BACKGROUND_STEP,
  buildProfile,
  firstInvalidStep,
  INTAKE_MAX,
  INTAKE_MIN,
  validateStep,
} from './draftRules';

const base: OnboardingDraft = {
  step: 6,
  prefilled: false,
  name: '',
  primaryLang: null,
  languages: [],
  program: null,
  grades: {
    ibPredicted: '',
    ibSubjects: [],
    apGpa: '',
    apExams: [],
    usGpa: '',
    usSat: '',
    usAct: '',
  },
  nationalities: [],
  residence: null,
  diplomaKind: null,
  diplomaCountry: null,
  intakeYear: '',
  openrouterKey: '',
  opencodeKey: '',
  storedKeys: { openrouter: false, opencode: false },
};

describe('AI key step (step 6): at least one key', () => {
  it('is valid with only an OpenCode key typed', () => {
    const d = { ...base, opencodeKey: 'oc-key' };
    expect(aiKeyMissing(d)).toBe(false);
    expect(validateStep(6, d)).toEqual({});
  });

  it('is valid with only an OpenCode key already stored', () => {
    const d = { ...base, storedKeys: { openrouter: false, opencode: true } };
    expect(validateStep(6, d)).toEqual({});
  });

  it('is valid with only an OpenRouter key', () => {
    const d = { ...base, openrouterKey: 'or-key' };
    expect(validateStep(6, d)).toEqual({});
  });

  it('is invalid when both keys are empty and neither is stored', () => {
    expect(aiKeyMissing(base)).toBe(true);
    expect(validateStep(6, base)).toEqual({ openrouterKey: { key: 'ai.errorAtLeastOne' } });
  });

  it('treats whitespace-only input as empty', () => {
    const d = { ...base, openrouterKey: '   ', opencodeKey: '  ' };
    expect(validateStep(6, d)).toEqual({ openrouterKey: { key: 'ai.errorAtLeastOne' } });
  });
});

/** A draft that passes every required step, so the optional background step is the only variable. */
const complete: OnboardingDraft = {
  ...base,
  step: BACKGROUND_STEP,
  name: 'Ana',
  primaryLang: 'es',
  program: 'IB',
};

describe('background step (5): nationalities, residence, diploma and intake year', () => {
  it('accepts an empty step', () => {
    expect(validateStep(BACKGROUND_STEP, complete)).toEqual({});
    expect(firstInvalidStep(complete)).toBeNull();
  });

  it('rejects a diploma without its issuing country, and a country without a diploma', () => {
    expect(validateStep(BACKGROUND_STEP, { ...complete, diplomaKind: 'IB' })).toEqual({
      diplomaCountry: { key: 'background.diplomaCountryRequired' },
    });
    expect(validateStep(BACKGROUND_STEP, { ...complete, diplomaCountry: 'CO' })).toEqual({
      diplomaKind: { key: 'background.diplomaKindRequired' },
    });
    expect(firstInvalidStep({ ...complete, diplomaKind: 'IB' })).toBe(BACKGROUND_STEP);
  });

  it('rejects an intake year outside the offered range', () => {
    expect(validateStep(BACKGROUND_STEP, { ...complete, intakeYear: String(INTAKE_MIN - 1) })).toEqual({
      intakeYear: { key: 'background.intakeRange', values: { min: INTAKE_MIN, max: INTAKE_MAX } },
    });
    expect(validateStep(BACKGROUND_STEP, { ...complete, intakeYear: '20xx' })).toEqual({
      intakeYear: { key: 'background.intakeRange', values: { min: INTAKE_MIN, max: INTAKE_MAX } },
    });
    expect(validateStep(BACKGROUND_STEP, { ...complete, intakeYear: String(INTAKE_MIN + 1) })).toEqual({});
  });

  it('builds nationalities, diploma and intake year into the profile', () => {
    const profile = buildProfile(
      {
        ...complete,
        nationalities: ['CO', 'CO', 'ES'],
        residence: 'CO',
        diplomaKind: 'NATIONAL',
        diplomaCountry: 'CO',
        intakeYear: String(INTAKE_MIN + 1),
      },
      'en',
    );
    expect(profile?.nationalities).toEqual(['CO', 'ES']);
    expect(profile?.residence).toBe('CO');
    expect(profile?.diploma).toEqual({ kind: 'NATIONAL', country: 'CO' });
    expect(profile?.intakeYear).toBe(INTAKE_MIN + 1);
  });

  it('omits skipped answers, and keeps the fields onboarding does not ask', () => {
    const existing = {
      name: 'Ana',
      primaryLang: 'es',
      uiLang: 'en' as const,
      languages: [],
      program: 'IB' as const,
      nationalities: ['CO'],
      residence: 'CO',
      residenceYears: 15,
      languageTests: [{ kind: 'IELTS' as const, lang: 'en', score: 6.5 }],
      priorDegree: false,
      intakeYear: 2024,
    };
    const profile = buildProfile({ ...complete, intakeYear: 'junk' }, 'en', existing);
    expect(profile?.nationalities).toBeUndefined();
    expect(profile?.residence).toBeUndefined();
    expect(profile?.intakeYear).toBeUndefined();
    expect(profile?.diploma).toBeUndefined();
    expect(profile?.residenceYears).toBe(15);
    expect(profile?.languageTests).toEqual([{ kind: 'IELTS', lang: 'en', score: 6.5 }]);
    expect(profile?.priorDegree).toBe(false);
  });
});

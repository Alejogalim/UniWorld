import type { Grades, Profile, UiLang } from '@/core/contracts';
import type { GradesDraft, OnboardingDraft } from './useOnboardingDraft';

/** A validation message: an onboarding i18n key plus its interpolation values. */
export interface FieldError {
  key: string;
  values?: Record<string, number>;
}
export type Errors = Record<string, FieldError>;

export const STEP_COUNT = 7;
export const NAME_MAX = 60;
/** The step that asks for nationalities, residence, diploma and intake year (all optional). */
export const BACKGROUND_STEP = 5;

const THIS_YEAR = new Date().getFullYear();
/** Intended intake year range offered in onboarding (this year and the six after it). */
export const INTAKE_MIN = THIS_YEAR;
export const INTAKE_MAX = THIS_YEAR + 6;

/** Parses a typed number, accepting a decimal comma. Empty input is `null`; junk is `NaN`. */
function parse(raw: string): number | null {
  const s = raw.trim().replace(',', '.');
  if (s === '') return null;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : Number.NaN;
}

function checkNumber(
  errors: Errors,
  field: string,
  raw: string,
  min: number,
  max: number,
  whole: boolean,
): number | null {
  const n = parse(raw);
  if (n === null) return null;
  const ok = Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n));
  if (!ok) {
    errors[field] = { key: whole ? 'grades.whole' : 'grades.range', values: { min, max } };
  }
  return ok ? n : null;
}

/** A subject or exam row: empty rows are skipped; a started row needs a name and a whole score 1..max. */
function checkRow(errors: Errors, id: string, name: string, score: string, max: number, nameKey: string) {
  if (name.trim() === '' && score.trim() === '') return;
  if (name.trim() === '') errors[`${id}-name`] = { key: nameKey };
  if (score.trim() === '') {
    errors[`${id}-score`] = { key: 'grades.scoreMissing', values: { min: 1, max } };
  } else {
    checkNumber(errors, `${id}-score`, score, 1, max, true);
  }
}

function validateGrades(d: OnboardingDraft, errors: Errors) {
  const g: GradesDraft = d.grades;
  if (d.program === 'IB') {
    checkNumber(errors, 'ibPredicted', g.ibPredicted, 0, 45, true);
    for (const row of g.ibSubjects) {
      checkRow(errors, `subject-${row.key}`, row.name, row.score, 7, 'grades.subjectName');
    }
  } else if (d.program === 'AP') {
    checkNumber(errors, 'apGpa', g.apGpa, 0, 5, false);
    for (const row of g.apExams) {
      checkRow(errors, `exam-${row.key}`, row.name, row.score, 5, 'grades.examName');
    }
  } else if (d.program === 'US') {
    checkNumber(errors, 'usGpa', g.usGpa, 0, 4, false);
    checkNumber(errors, 'usSat', g.usSat, 400, 1600, true);
    checkNumber(errors, 'usAct', g.usAct, 1, 36, true);
  }
}

/** True when no AI key is typed or already stored. At least one of OpenRouter or OpenCode Go is required. */
export function aiKeyMissing(d: OnboardingDraft): boolean {
  const hasOpenRouter = d.openrouterKey.trim() !== '' || d.storedKeys.openrouter;
  const hasOpenCode = d.opencodeKey.trim() !== '' || d.storedKeys.opencode;
  return !hasOpenRouter && !hasOpenCode;
}

/**
 * Validation for one step. Step 0 (welcome) has no rules; step 6 is the AI key step (at least one key).
 */
export function validateStep(step: number, d: OnboardingDraft): Errors {
  const errors: Errors = {};
  if (step === 1) {
    const name = d.name.trim();
    if (name === '') errors.name = { key: 'name.errorRequired' };
    else if (name.length > NAME_MAX) errors.name = { key: 'name.errorTooLong', values: { max: NAME_MAX } };
  }
  if (step === 2) {
    if (!d.primaryLang) errors.primaryLang = { key: 'languages.errorPrimaryRequired' };
    const seen = new Set<string>();
    for (const row of d.languages) {
      if (!row.lang) errors[`lang-${row.key}`] = { key: 'languages.errorLangMissing' };
      else if (row.lang === d.primaryLang) errors[`lang-${row.key}`] = { key: 'languages.errorPrimaryRepeat' };
      else if (seen.has(row.lang)) errors[`lang-${row.key}`] = { key: 'languages.errorDuplicate' };
      else seen.add(row.lang);
      if (!row.level) errors[`level-${row.key}`] = { key: 'languages.errorLevelMissing' };
    }
  }
  if (step === 3 && !d.program) errors.program = { key: 'program.errorRequired' };
  if (step === 4) validateGrades(d, errors);
  if (step === BACKGROUND_STEP) validateBackground(d, errors);
  if (step === 6 && aiKeyMissing(d)) {
    errors.openrouterKey = { key: 'ai.errorAtLeastOne' };
  }
  return errors;
}

/**
 * The optional step only rejects half-answers: a diploma needs both a kind and an issuing
 * country, and a typed intake year must be a whole year inside the offered range.
 */
function validateBackground(d: OnboardingDraft, errors: Errors) {
  if (d.diplomaKind && !d.diplomaCountry) {
    errors.diplomaCountry = { key: 'background.diplomaCountryRequired' };
  }
  if (!d.diplomaKind && d.diplomaCountry) {
    errors.diplomaKind = { key: 'background.diplomaKindRequired' };
  }
  const year = parse(d.intakeYear);
  if (year !== null && (!Number.isInteger(year) || year < INTAKE_MIN || year > INTAKE_MAX)) {
    errors.intakeYear = { key: 'background.intakeRange', values: { min: INTAKE_MIN, max: INTAKE_MAX } };
  }
}

/** First step (1–5) whose rules fail, so Finish can send the student back to it. */
export function firstInvalidStep(d: OnboardingDraft): number | null {
  for (const step of [1, 2, 3, 4, BACKGROUND_STEP]) {
    if (Object.keys(validateStep(step, d)).length > 0) return step;
  }
  return null;
}

/** Grades for the chosen program only. Empty fields are omitted; no zeros, no empty objects. */
export function buildGrades(d: OnboardingDraft): Grades | undefined {
  const g = d.grades;
  const num = (raw: string) => parse(raw) ?? undefined;
  if (d.program === 'IB') {
    const subjects = g.ibSubjects
      .filter((r) => r.name.trim() !== '' || r.score.trim() !== '')
      .map((r) => ({ name: r.name.trim(), level: r.level, score: Number(parse(r.score)) }));
    const ib: NonNullable<Grades['ib']> = {};
    const predictedTotal = num(g.ibPredicted);
    if (predictedTotal !== undefined) ib.predictedTotal = predictedTotal;
    if (subjects.length > 0) ib.subjects = subjects;
    return Object.keys(ib).length > 0 ? { ib } : undefined;
  }
  if (d.program === 'AP') {
    const exams = g.apExams
      .filter((r) => r.name.trim() !== '' || r.score.trim() !== '')
      .map((r) => ({ name: r.name.trim(), score: Number(parse(r.score)) }));
    const ap: NonNullable<Grades['ap']> = {};
    const gpa = num(g.apGpa);
    if (gpa !== undefined) ap.gpa = gpa;
    if (exams.length > 0) ap.exams = exams;
    return Object.keys(ap).length > 0 ? { ap } : undefined;
  }
  if (d.program === 'US') {
    const us: NonNullable<Grades['us']> = {};
    const gpa = num(g.usGpa);
    const sat = num(g.usSat);
    const act = num(g.usAct);
    if (gpa !== undefined) us.gpaUnweighted = gpa;
    if (sat !== undefined) us.sat = sat;
    if (act !== undefined) us.act = act;
    return Object.keys(us).length > 0 ? { us } : undefined;
  }
  return undefined;
}

/**
 * Builds the saved profile. Returns null if a required field is missing (Finish checks first).
 * `existing` keeps the answers onboarding does not ask (residence years, language tests, prior
 * degree, budget, counselor facts) alive when the student edits the profile from Settings; the
 * fields this flow does own are rewritten, and cleared when the student skipped them.
 */
export function buildProfile(d: OnboardingDraft, uiLang: UiLang, existing?: Profile | null): Profile | null {
  const name = d.name.trim();
  if (name === '' || !d.primaryLang || !d.program) return null;
  const languages: Profile['languages'] = [];
  for (const row of d.languages) {
    if (!row.lang || !row.level) return null;
    languages.push({ lang: row.lang, level: row.level });
  }
  const profile: Profile = {
    ...(existing ?? {}),
    name,
    primaryLang: d.primaryLang,
    uiLang,
    languages,
    program: d.program,
  };
  delete profile.grades;
  const grades = buildGrades(d);
  if (grades) profile.grades = grades;
  delete profile.nationalities;
  const nationalities = [...new Set(d.nationalities)];
  if (nationalities.length > 0) profile.nationalities = nationalities;
  delete profile.residence;
  if (d.residence) profile.residence = d.residence;
  delete profile.diploma;
  if (d.diplomaKind && d.diplomaCountry) {
    profile.diploma = { kind: d.diplomaKind, country: d.diplomaCountry };
  }
  delete profile.intakeYear;
  const intakeYear = parse(d.intakeYear);
  if (intakeYear !== null && Number.isFinite(intakeYear)) profile.intakeYear = intakeYear;
  return profile;
}

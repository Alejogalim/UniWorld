import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type {
  CounselorFacts,
  CounselorWeights,
  Diploma,
  Grades,
  LanguageTest,
  Profile,
  Level,
  Lang,
} from '@/core/contracts';
import { counselorFactsSchema, counselorWeightsSchema } from '@/core/schemas';

type Budget = NonNullable<Profile['budget']>;

interface ProfileState {
  profile: Profile | null;
  loaded: boolean;
  load(): Promise<void>;
  save(p: Profile): Promise<void>;
  /** Merges a patch into the current profile: facts from the counselor, weights from the sliders. */
  update(patch: Partial<Profile>): Promise<void>;
}

interface ProfileRow {
  name: string;
  primary_lang: string;
  ui_lang: Profile['uiLang'];
  residence_country: string | null;
  program: Profile['program'];
  grades_json: string | null;
  nationalities_json: string | null;
  residence_years: number | null;
  diploma_json: string | null;
  language_tests_json: string | null;
  intake_year: number | null;
  prior_degree: number | null;
  university_years_completed: number | null;
  budget_json: string | null;
  counselor_facts_json: string | null;
  weights_json: string | null;
}

interface LanguageRow {
  lang_code: string;
  level: Level;
}

/** What `db_profile_load` returns: the row and its languages, read in Rust. */
interface ProfileLoad {
  row: ProfileRow | null;
  languages: LanguageRow[];
}

/** `db_profile_save` payload: JSON columns stay strings, so the store keeps owning their shape. */
interface ProfileInput {
  name: string;
  primaryLang: string;
  uiLang: string;
  residence: string | null;
  program: Profile['program'];
  gradesJson: string | null;
  nationalitiesJson: string | null;
  residenceYears: number | null;
  diplomaJson: string | null;
  languageTestsJson: string | null;
  intakeYear: number | null;
  priorDegree: number | null;
  universityYearsCompleted: number | null;
  budgetJson: string | null;
  counselorFactsJson: string | null;
  weightsJson: string | null;
  languages: { langCode: string; level: Level }[];
  now: string;
}

/** A JSON column that a hand-edited database could have corrupted. */
function parseJson<T = unknown>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export function readCounselorFacts(raw: string | null): CounselorFacts | undefined {
  const parsed = counselorFactsSchema.safeParse(parseJson(raw));
  return parsed.success ? (parsed.data as CounselorFacts) : undefined;
}

export function readWeights(raw: string | null): CounselorWeights | undefined {
  const parsed = counselorWeightsSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : undefined;
}

/**
 * Profile writes are serialized: the counselor saves facts and the sliders save
 * weights at almost the same moment, and a lost update would silently undo one.
 */
let writes: Promise<void> = Promise.resolve();
function serialized(task: () => Promise<void>): Promise<void> {
  const next = writes.then(task);
  writes = next.catch(() => undefined);
  return next;
}

async function writeProfile(p: Profile): Promise<void> {
  const now = new Date().toISOString();
  const grades = p.grades ? JSON.stringify(p.grades) : null;
  const facts = p.counselorFacts ? JSON.stringify(p.counselorFacts) : null;
  const weights = p.weights ? JSON.stringify(p.weights) : null;
  const nationalities = p.nationalities ? JSON.stringify(p.nationalities) : null;
  const diploma = p.diploma ? JSON.stringify(p.diploma) : null;
  const languageTests = p.languageTests ? JSON.stringify(p.languageTests) : null;
  const budget = p.budget ? JSON.stringify(p.budget) : null;
  // lang_code is the primary key: a repeated code would fail the insert and lose the list, so keep one row per code.
  const languages = [...new Map(p.languages.map((l) => [l.lang as Lang, l.level])).entries()];
  try {
    // One Rust command writes the row and its languages in a single transaction.
    await invoke<void>('db_profile_save', {
      input: {
        name: p.name,
        primaryLang: p.primaryLang,
        uiLang: p.uiLang,
        residence: p.residence ?? null,
        program: p.program,
        gradesJson: grades,
        nationalitiesJson: nationalities,
        residenceYears: p.residenceYears ?? null,
        diplomaJson: diploma,
        languageTestsJson: languageTests,
        intakeYear: p.intakeYear ?? null,
        priorDegree: p.priorDegree === undefined ? null : p.priorDegree ? 1 : 0,
        universityYearsCompleted: p.universityYearsCompleted ?? null,
        budgetJson: budget,
        counselorFactsJson: facts,
        weightsJson: weights,
        languages: languages.map(([langCode, level]) => ({ langCode, level })),
        now,
      } satisfies ProfileInput,
    });
  } catch (err) {
    // Some of the write may have landed: reload so the store shows what the database really holds.
    await useProfile.getState().load().catch(() => undefined);
    throw err;
  }
  useProfile.setState({ profile: p, loaded: true });
}

export const useProfile = create<ProfileState>((set) => ({
  profile: null,
  loaded: false,

  async load() {
    const { row, languages: langRows } = await invoke<ProfileLoad>('db_profile_load');
    if (!row) {
      set({ profile: null, loaded: true });
      return;
    }
    const profile: Profile = {
      name: row.name,
      primaryLang: row.primary_lang,
      uiLang: row.ui_lang,
      languages: langRows.map((l) => ({ lang: l.lang_code, level: l.level })),
      program: row.program,
    };
    if (row.residence_country) profile.residence = row.residence_country;
    const grades = parseJson<Grades>(row.grades_json);
    if (grades) profile.grades = grades;
    // ----- plan 44 fields (asked once, or inline from the programme page) -----
    const nationalities = parseJson<string[]>(row.nationalities_json);
    if (nationalities) profile.nationalities = nationalities;
    if (row.residence_years !== null) profile.residenceYears = row.residence_years;
    const diploma = parseJson<Diploma>(row.diploma_json);
    if (diploma) profile.diploma = diploma;
    const languageTests = parseJson<LanguageTest[]>(row.language_tests_json);
    if (languageTests) profile.languageTests = languageTests;
    if (row.intake_year !== null) profile.intakeYear = row.intake_year;
    if (row.prior_degree !== null) profile.priorDegree = row.prior_degree === 1;
    if (row.university_years_completed !== null) {
      profile.universityYearsCompleted = row.university_years_completed;
    }
    const budget = parseJson<Budget>(row.budget_json);
    if (budget) profile.budget = budget;
    // ----- plan 43: what the counselor learned, and the student's sliders -----
    const counselorFacts = readCounselorFacts(row.counselor_facts_json);
    if (counselorFacts) profile.counselorFacts = counselorFacts;
    const weights = readWeights(row.weights_json);
    if (weights) profile.weights = weights;
    set({ profile, loaded: true });
  },

  async save(p) {
    // A caller that does not know about the counselor fields (onboarding, the
    // inline detail answers) must not wipe what the counselor learned or the
    // student's saved sliders.
    const current = useProfile.getState().profile;
    const merged: Profile = current
      ? {
          ...p,
          counselorFacts: p.counselorFacts ?? current.counselorFacts,
          weights: p.weights ?? current.weights,
        }
      : p;
    await serialized(() => writeProfile(merged));
  },

  async update(patch) {
    await serialized(async () => {
      const current = useProfile.getState().profile;
      if (!current) return;
      await writeProfile({ ...current, ...patch });
    });
  },
}));

/**
 * SQLite persistence for the programme detail page (migration 011).
 *
 * - `SqlProgrammeDetailStore` is the shared per-programme cache: the
 *   diploma-neutral `ProgrammeDetail`, the fingerprint of the pages it read,
 *   and the checked date. Personal verdicts never go in here.
 * - The answer methods keep the plan-44 profile answers (nationalities,
 *   residence years, diploma, tests, intake...) so an inline "one more answer"
 *   survives the next open. They live in their own table because the base
 *   profile table predates them.
 */
import type {
  Diploma,
  LanguageTest,
  Money,
  Profile,
  ProfileField,
  ProgrammeDetail,
} from '../core/contracts';
import type {
  CachedProgrammeDetail,
  PageFingerprint,
  ProgrammeDetailCache,
} from '../core/detail/cache';
import type { SqlClient } from '../core/ports';

interface DetailRow {
  detail_json: string;
  fingerprints_json: string;
  checked_at: string;
}

export class SqlProgrammeDetailStore implements ProgrammeDetailCache {
  constructor(private readonly sql: SqlClient) {}

  async get(rowKey: string): Promise<CachedProgrammeDetail | null> {
    const rows = await this.sql.query<DetailRow>(
      'SELECT detail_json, fingerprints_json, checked_at FROM programme_detail_cache WHERE row_key = ? LIMIT 1',
      [rowKey],
    );
    const row = rows[0];
    if (!row) return null;
    try {
      const detail = JSON.parse(row.detail_json) as ProgrammeDetail;
      const fingerprints = JSON.parse(row.fingerprints_json) as PageFingerprint[];
      return { detail, fingerprints, checkedAt: row.checked_at };
    } catch {
      return null;
    }
  }

  async put(rowKey: string, value: CachedProgrammeDetail): Promise<void> {
    await this.sql.execute(
      `INSERT OR REPLACE INTO programme_detail_cache (row_key, key, detail_json, fingerprints_json, checked_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        rowKey,
        value.detail.key,
        JSON.stringify(value.detail),
        JSON.stringify(value.fingerprints),
        value.checkedAt,
      ],
    );
  }
}

interface AnswerRow {
  field: string;
  value_json: string;
}

/** The plan-44 profile fields an inline answer may set. */
const ANSWER_FIELDS = [
  'nationalities',
  'residence',
  'residenceYears',
  'diploma',
  'grades',
  'languageTests',
  'intakeYear',
  'priorDegree',
  'universityYearsCompleted',
  'budget',
] as const;

export type DetailAnswerField = (typeof ANSWER_FIELDS)[number];

export async function loadProfileAnswers(
  sql: SqlClient,
): Promise<Partial<Pick<Profile, DetailAnswerField>>> {
  const rows = await sql.query<AnswerRow>('SELECT field, value_json FROM profile_detail_answer');
  const answers: Record<string, unknown> = {};
  for (const row of rows) {
    if (!(ANSWER_FIELDS as readonly string[]).includes(row.field)) continue;
    try {
      answers[row.field] = JSON.parse(row.value_json) as unknown;
    } catch {
      // A corrupted row is ignored: the next answer overwrites it.
    }
  }
  return answers as Partial<Pick<Profile, DetailAnswerField>>;
}

export async function saveProfileAnswer(
  sql: SqlClient,
  field: DetailAnswerField,
  value: unknown,
): Promise<void> {
  await sql.execute(
    `INSERT OR REPLACE INTO profile_detail_answer (field, value_json, updated_at) VALUES (?, ?, ?)`,
    [field, JSON.stringify(value), new Date().toISOString()],
  );
}

/** The loaded answers merged over the base profile, without touching the base fields. */
export function mergeProfileAnswers(
  profile: Profile | null,
  answers: Partial<Pick<Profile, DetailAnswerField>>,
): Profile | null {
  if (!profile) return null;
  const merged: Profile = { ...profile };
  if (answers.nationalities) merged.nationalities = answers.nationalities;
  if (answers.residence) merged.residence = answers.residence;
  if (typeof answers.residenceYears === 'number') merged.residenceYears = answers.residenceYears;
  if (answers.diploma) merged.diploma = answers.diploma as Diploma;
  if (answers.grades) merged.grades = answers.grades as Profile['grades'];
  if (answers.languageTests) merged.languageTests = answers.languageTests as LanguageTest[];
  if (typeof answers.intakeYear === 'number') merged.intakeYear = answers.intakeYear;
  if (typeof answers.priorDegree === 'boolean') merged.priorDegree = answers.priorDegree;
  if (typeof answers.universityYearsCompleted === 'number') {
    merged.universityYearsCompleted = answers.universityYearsCompleted;
  }
  if (answers.budget) merged.budget = answers.budget as { maxPerYear: Money } | { freeOnly: true };
  return merged;
}

/** Which profile field an answer sets when the verdict asked for `subjects`. */
export function answerFieldFor(field: ProfileField): DetailAnswerField {
  return field === 'subjects' ? 'grades' : field;
}

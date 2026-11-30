import { getDb } from '@/db/client';
import { resetCounselorState } from '@/ui/screens/counselor/useCounselor';
import { resetFinderState } from '@/ui/screens/finder/useFinder';
import { useOnboardingDraft } from '@/ui/screens/onboarding/useOnboardingDraft';
import i18n from '@/i18n';
import { useTheme } from '@/app/theme';
import { deleteSecret } from '@/store/secrets';
import { useTracked } from '@/store/tracked';
import { useProfile } from '@/store/profile';

/** Child tables first, so the foreign keys never block a delete. `settings` goes last. */
const TABLES = [
  'counselor_message',
  'career_path',
  'counselor_session',
  'uni_search',
  'uni_detail_cache',
  'source_cache',
  'programme_detail_cache',
  'tracked_uni',
  'profile_language',
  'profile',
  'settings',
];

/** Tables the export/import JSON may carry. Import never interpolates a name outside this list. */
const EXPORT_TABLES = [
  'profile',
  'profile_language',
  'tracked_uni',
  'uni_search',
  'uni_detail_cache',
  'counselor_session',
  'counselor_message',
  'career_path',
  'settings',
];

export interface ExportFile {
  version: 1;
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Dumps every exportable table as-is into one JSON object. */
export async function exportAllData(): Promise<ExportFile> {
  const db = await getDb();
  const tables: ExportFile['tables'] = {};
  for (const table of EXPORT_TABLES) {
    tables[table] = await db.select<Record<string, unknown>[]>(`SELECT * FROM ${table}`);
  }
  return { version: 1, exportedAt: new Date().toISOString(), tables };
}

/**
 * Allowed columns per table, mirroring the schema after 001_init.sql plus later migrations
 * (002, 003, 006). Import interpolates column names into SQL, so a row carrying a column
 * outside this map would otherwise smuggle arbitrary SQL through the webview bridge.
 */
const ALLOWED_COLUMNS: Record<(typeof EXPORT_TABLES)[number], readonly string[]> = {
  profile: [
    'id', 'name', 'primary_lang', 'ui_lang', 'citizenship_country', 'residence_country', 'program',
    'grades_json', 'created_at', 'updated_at', 'counselor_facts_json', 'weights_json',
    'nationalities_json', 'residence_years', 'diploma_json', 'language_tests_json', 'intake_year',
    'prior_degree', 'university_years_completed', 'budget_json',
  ],
  profile_language: ['lang_code', 'level'],
  counselor_session: ['id', 'started_at', 'provider', 'weights_json', 'status', 'notes_json'],
  counselor_message: ['id', 'session_id', 'role', 'content', 'created_at'],
  career_path: [
    'id', 'session_id', 'title', 'summary', 'why_you', 'degree_keywords_json', 'fit_breakdown_json',
    'saved', 'kind', 'next_steps_json', 'field_of_study', 'overall', 'facts_json', 'batch', 'reaction',
    'reaction_why',
  ],
  uni_search: ['id', 'careers_json', 'scope_json', 'filters_json', 'created_at', 'results_json', 'rejected_count'],
  uni_detail_cache: ['ror_id', 'program_key', 'detail_json', 'checked_at'],
  tracked_uni: [
    'id', 'ror_id', 'name', 'city', 'program_name', 'detail_program', 'status', 'deadline',
    'required_exams_json', 'language', 'country_code', 'notes', 'added_at', 'updated_at',
    'deadline_fact_json', 'checked_at', 'programme_row_json', 'programme_key',
  ],
  settings: ['key', 'value'],
};

/** Rejects unknown tables, bad row lists and unknown columns before any DELETE runs. */
function validateImport(file: unknown): Record<string, Record<string, unknown>[]> {
  if (typeof file !== 'object' || file === null) throw new Error('Not a UniWorld export.');
  const parsed = file as { version?: unknown; tables?: unknown };
  if (parsed.version !== 1) throw new Error('Unsupported export version.');
  if (typeof parsed.tables !== 'object' || parsed.tables === null) throw new Error('No tables in export.');
  const tables = parsed.tables as Record<string, unknown>;

  for (const table of Object.keys(tables)) {
    if (!ALLOWED_COLUMNS[table as keyof typeof ALLOWED_COLUMNS]) {
      throw new Error(`Unknown table ${table} in export.`);
    }
  }
  for (const table of EXPORT_TABLES) {
    const rows = tables[table];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw new Error(`Table ${table} is not a row list.`);
    for (const row of rows) {
      if (typeof row !== 'object' || row === null) throw new Error(`Table ${table} has a bad row.`);
      for (const col of Object.keys(row)) {
        if (!ALLOWED_COLUMNS[table as keyof typeof ALLOWED_COLUMNS].includes(col)) {
          throw new Error(`Unknown column ${col} in table ${table}.`);
        }
      }
    }
  }
  return tables as Record<string, Record<string, unknown>[]>;
}

/**
 * Imports a previously exported file: clears each whitelisted table, then bulk-inserts the
 * exported rows with parameterized statements. Table and column names come only from the
 * whitelist; row values are never interpolated into SQL. The whole import is one transaction
 * (BEGIN IMMEDIATE ... COMMIT), so a failure leaves the previous data untouched.
 */
export async function importAllData(file: unknown): Promise<void> {
  const tables = validateImport(file);

  const db = await getDb();
  // One execute call, so the import cannot land halfway through a failure.
  // tauri-plugin-sql binds all values sequentially over one sqlx::query, so the $N
  // placeholders continue counting across statements instead of restarting per row.
  const parts: string[] = ['BEGIN IMMEDIATE;'];
  const params: unknown[] = [];
  let n = 0;
  for (const table of EXPORT_TABLES) {
    const rows = tables[table];
    if (rows === undefined) continue;
    parts.push(`DELETE FROM ${table};`);
    for (const row of rows) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      const placeholders = cols.map(() => `$${++n}`).join(', ');
      parts.push(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders});`,
      );
      params.push(...cols.map((col) => row[col] ?? null));
    }
  }
  parts.push('COMMIT;');
  try {
    await db.execute(parts.join(' '), params);
  } catch (err) {
    // Pooled connections: without an explicit rollback the aborted transaction may
    // stay open on whichever connection the pool hands out next.
    await db.execute('ROLLBACK;').catch(() => {});
    throw err;
  }
}

/** Downloads the export as a JSON file the Import row can read back. */
export function downloadExport(file: ExportFile): void {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `uniworld-export-${file.exportedAt.slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Writes the same JSON export to disk before a delete, so a mistaken erase is recoverable.
 * A failed backup never blocks the delete: the caller only logs it.
 */
export async function backupBeforeDelete(): Promise<void> {
  const file = await exportAllData();
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `uniworld-backup-${file.exportedAt.slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Resets every in-memory store so the app behaves like a first launch. */
async function resetStores(): Promise<void> {
  useProfile.setState({ profile: null, loaded: true });
  useTracked.setState({ items: [], loaded: false });
  resetFinderState();
  resetCounselorState();
  useOnboardingDraft.getState().reset();
  await i18n.changeLanguage('en');
}

/**
 * Replaces everything UniWorld keeps on this computer with an imported file, then resets
 * every in-memory store so the screens reflect the imported rows at once.
 */
export async function importAndApply(file: unknown): Promise<void> {
  await importAllData(file);
  await resetStores();
}

/**
 * Deletes everything stored on this computer, then resets every in-memory store so
 * the app behaves like a first launch. Keys are removed from the OS keychain as well.
 */
export async function deleteAllLocalData(): Promise<void> {
  // Backup first: a download failure must never block the delete, so it is caught and dropped.
  try {
    await backupBeforeDelete();
  } catch (err) {
    console.warn('Backup before delete failed:', err);
  }

  // Keys first: if the keychain refuses, nothing else has been touched yet.
  await deleteSecret('openrouter');
  await deleteSecret('opencode');

  try {
    // Written before the delete so the theme row is then removed with the rest of the settings.
    await useTheme.getState().setMode('system');

    // One multi-statement call, so the deletes are not split across pooled connections.
    const db = await getDb();
    await db.execute(TABLES.map((table) => `DELETE FROM ${table};`).join(' '));
  } finally {
    // Runs whether or not the deletes succeeded, so memory never keeps data the database lost.
    await resetStores();
  }
}

import { invoke } from '@tauri-apps/api/core';
import { resetCounselorState } from '@/ui/screens/counselor/useCounselor';
import { resetFinderState } from '@/ui/screens/finder/useFinder';
import { useOnboardingDraft } from '@/ui/screens/onboarding/useOnboardingDraft';
import i18n from '@/i18n';
import { useTheme } from '@/app/theme';
import { SCORECARD_KEY_ACCOUNT } from '@/core/sources/scorecard';
import { deleteSecret } from '@/store/secrets';
import { useTracked } from '@/store/tracked';
import { useProfile } from '@/store/profile';

export interface ExportFile {
  version: 1;
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/**
 * Dumps every exportable table as-is into one JSON object. Rust owns the table list and reads the
 * rows (`db_export`), so an export can only ever carry the tables the schema knows.
 */
export function exportAllData(): Promise<ExportFile> {
  return invoke<ExportFile>('db_export', { exportedAt: new Date().toISOString() });
}

/**
 * Imports a previously exported file: `db_import` validates every table and column name against
 * its own whitelist, then clears each exportable table and bulk-inserts the rows in one
 * transaction, so a failure leaves the previous data untouched.
 */
export function importAllData(file: unknown): Promise<void> {
  return invoke<void>('db_import', { file });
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
  await deleteSecret('commandcode');
  await invoke<void>('secret_delete', { account: SCORECARD_KEY_ACCOUNT });

  try {
    // Written before the delete so the theme row is then removed with the rest of the settings.
    await useTheme.getState().setMode('system');

    // One Rust command, one transaction: the table list lives in src-tauri/src/store.rs.
    await invoke<void>('db_delete_all');
  } finally {
    // Runs whether or not the deletes succeeded, so memory never keeps data the database lost.
    await resetStores();
  }
}

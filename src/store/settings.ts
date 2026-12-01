import { notifyAiConfigChanged } from '@/core/ai/configEvents';
import { getDb } from '@/db/client';

/** Non-secret settings keys. The model and provider keys are read by the core: keep the names. */
export type SettingKey =
  | 'theme'
  | 'model'
  | 'model_opencode'
  | 'default_provider'
  | 'deadline_notify_state'
  | 'map_mode'
  | 'perf_hint_seen';

/** The keys the AI clients read: a change to one invalidates their cached clients. */
const AI_KEYS: ReadonlySet<SettingKey> = new Set<SettingKey>([
  'model',
  'model_opencode',
  'default_provider',
]);

export async function getSetting(key: SettingKey): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<{ value: string | null }[]>(
    'SELECT value FROM settings WHERE key = $1',
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function setSetting(key: SettingKey, value: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
  if (AI_KEYS.has(key)) notifyAiConfigChanged();
}

export async function deleteSetting(key: SettingKey): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM settings WHERE key = $1', [key]);
  if (AI_KEYS.has(key)) notifyAiConfigChanged();
}

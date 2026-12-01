import { invoke } from '@tauri-apps/api/core';
import { notifyAiConfigChanged } from '@/core/ai/configEvents';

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

/** Reads through the Rust `db_setting_get` command: the webview never runs SQL. */
export function getSetting(key: SettingKey): Promise<string | null> {
  return invoke<string | null>('db_setting_get', { key });
}

export async function setSetting(key: SettingKey, value: string): Promise<void> {
  await invoke<void>('db_setting_set', { key, value });
  if (AI_KEYS.has(key)) notifyAiConfigChanged();
}

export async function deleteSetting(key: SettingKey): Promise<void> {
  await invoke<void>('db_setting_delete', { key });
  if (AI_KEYS.has(key)) notifyAiConfigChanged();
}

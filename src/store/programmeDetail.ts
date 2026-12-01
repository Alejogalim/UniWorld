/**
 * SQLite persistence for the programme detail page (migration 011), through the Rust
 * `db_programme_detail_*` commands.
 *
 * `TauriProgrammeDetailStore` is the shared per-programme cache: the diploma-neutral
 * `ProgrammeDetail`, the fingerprint of the pages it read, and the checked date. Personal
 * verdicts never go in here; the plan-44 profile answers live on the profile row itself
 * (`src/store/profile.ts`).
 */
import { invoke } from '@tauri-apps/api/core';
import type { ProgrammeDetail } from '../core/contracts';
import type {
  CachedProgrammeDetail,
  PageFingerprint,
  ProgrammeDetailCache,
} from '../core/detail/cache';

interface DetailRow {
  detail_json: string;
  fingerprints_json: string;
  checked_at: string;
}

export class TauriProgrammeDetailStore implements ProgrammeDetailCache {
  async get(rowKey: string): Promise<CachedProgrammeDetail | null> {
    const row = await invoke<DetailRow | null>('db_programme_detail_get', { rowKey });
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
    await invoke<void>('db_programme_detail_put', {
      row: {
        rowKey,
        key: value.detail.key,
        detailJson: JSON.stringify(value.detail),
        fingerprintsJson: JSON.stringify(value.fingerprints),
        checkedAt: value.checkedAt,
      },
    });
  }
}

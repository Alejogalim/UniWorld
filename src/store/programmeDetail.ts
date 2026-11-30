/**
 * SQLite persistence for the programme detail page (migration 011).
 *
 * `SqlProgrammeDetailStore` is the shared per-programme cache: the
 * diploma-neutral `ProgrammeDetail`, the fingerprint of the pages it read, and
 * the checked date. Personal verdicts never go in here; the plan-44 profile
 * answers live on the profile row itself (`src/store/profile.ts`).
 */
import type { ProgrammeDetail } from '../core/contracts';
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

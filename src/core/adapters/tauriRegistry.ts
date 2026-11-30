/**
 * `RegistryPort` over the Rust commands in src-tauri/src/registry.rs.
 *
 * Rust opens the bundled data/registry.sqlite read-only on the first query and
 * answers one indexed SELECT per call, so the webview never sees the 11 MB JSON
 * and never builds an index on the UI thread.
 */
import { invoke } from '@tauri-apps/api/core';
import type { UniversityRecord } from '../grounding/types';
import type { RegistryCandidate, RegistryNameEntry, RegistryPort } from '../ports';

interface RegistryEntryDto {
  reason: string;
  record: UniversityRecord;
}

function reasonOf(value: string): RegistryNameEntry['reason'] {
  return value === 'alias' || value === 'acronym' ? value : 'name';
}

export class TauriRegistryStore implements RegistryPort {
  async size(): Promise<number> {
    return invoke<number>('registry_size');
  }

  async byRorId(rorId: string): Promise<UniversityRecord | null> {
    return invoke<UniversityRecord | null>('registry_by_ror_id', { rorId });
  }

  async nameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.entries(key, false);
  }

  async fullNameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.entries(key, true);
  }

  private async entries(key: string, full: boolean): Promise<RegistryNameEntry[]> {
    const rows = await invoke<RegistryEntryDto[]>('registry_name_entries', { key, full });
    return rows.map((row) => ({ record: row.record, reason: reasonOf(row.reason) }));
  }

  async domainRecords(candidates: string[]): Promise<RegistryCandidate[]> {
    if (candidates.length === 0) return [];
    return invoke<RegistryCandidate[]>('registry_domain_records', { candidates });
  }

  async tokenRecords(tokens: string[]): Promise<RegistryCandidate[]> {
    if (tokens.length === 0) return [];
    return invoke<RegistryCandidate[]>('registry_token_records', { tokens });
  }

  async countryRecords(countryCode: string): Promise<RegistryCandidate[]> {
    return invoke<RegistryCandidate[]>('registry_country_records', { code: countryCode });
  }
}

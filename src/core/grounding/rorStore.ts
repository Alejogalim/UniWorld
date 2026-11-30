import { ROR_FUZZY_MARGIN, ROR_FUZZY_THRESHOLD } from '../config';
import {
  domainCandidates,
  hostOf,
  nameSimilarity,
  nameTokens,
  normalizeText,
  normalizedName,
} from '../normalize';
import type { CandidateIdentity, RorMatch, UniversityRecord } from './types';
import type { RegistryCandidate, RegistryNameEntry, RegistryPort } from '../ports';

type NameEntry = RegistryNameEntry;

const MAIN_MARKERS = [
  'university',
  'universitat',
  'universidade',
  'universidad',
  'universite',
  'universita',
  'universiteit',
  'polytechnic',
  'institute of technology',
];

const UNIT_MARKERS = [
  'college',
  'institute',
  'school',
  'centre',
  'center',
  'academy',
  'department',
  'faculty',
  'hospital',
  'research',
  'campus',
  'consortium',
  'foundation',
  'graduate',
  'library',
  'museum',
  'laboratory',
  'observatory',
];

function looksLikeUnit(record: Pick<UniversityRecord, 'name'>): boolean {
  const name = normalizeText(record.name);
  return UNIT_MARKERS.some((marker) => name.includes(marker));
}

function looksLikeMain(record: Pick<UniversityRecord, 'name'>): boolean {
  const name = normalizeText(record.name);
  return MAIN_MARKERS.some((marker) => name.includes(marker)) || !looksLikeUnit(record);
}

/** The label that identifies an institution inside a domain: ox.ac.uk -> ox. */
export function domainLabel(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length >= 3 && (parts[parts.length - 2] === 'ac' || parts[parts.length - 2] === 'co' ||
      parts[parts.length - 2] === 'edu' || parts[parts.length - 2] === 'com' ||
      parts[parts.length - 2] === 'org' || parts[parts.length - 2] === 'gov' ||
      parts[parts.length - 2] === 'net')) {
    return parts[parts.length - 3] ?? '';
  }
  return parts[parts.length - 2] ?? parts[0] ?? '';
}

const ROR_ID_RE = /^https:\/\/ror\.org\/0[a-z0-9]{8}$/i;

export function isUniversityRecord(value: unknown): value is UniversityRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.ror_id === 'string' &&
    typeof r.name === 'string' &&
    Array.isArray(r.aliases) &&
    Array.isArray(r.acronyms) &&
    typeof r.country_code === 'string' &&
    Array.isArray(r.domains)
  );
}

export function normalizeRorId(id: string): string {
  const trimmed = id.trim();
  if (ROR_ID_RE.test(trimmed)) return trimmed.toLowerCase();
  if (/^0[a-z0-9]{8}$/i.test(trimmed)) return `https://ror.org/${trimmed.toLowerCase()}`;
  return trimmed.toLowerCase();
}

function countryMatches(
  record: Pick<UniversityRecord, 'country_code' | 'country_name'>,
  identity: CandidateIdentity,
): boolean {
  const code = identity.country?.trim().toUpperCase() ?? '';
  if (/^[A-Z]{2}$/.test(code)) return record.country_code.toUpperCase() === code;
  const name = identity.country?.trim();
  if (!name) return true;
  const normalized = normalizeText(name);
  if (!normalized) return true;
  return (
    normalizeText(record.country_name) === normalized ||
    normalizeText(record.country_code) === normalized
  );
}

/**
 * ROR matching over a `RegistryPort` (data/registry.sqlite through Rust in the
 * app, bun:sqlite in tests and the CLI). The matching rules are unchanged: the
 * port answers the same index questions the in-memory maps used to, with the
 * keys this file computes.
 */
export class RorStore {
  constructor(private readonly registry: RegistryPort) {}

  async size(): Promise<number> {
    return this.registry.size();
  }

  async byRorId(rorId: string): Promise<UniversityRecord | null> {
    return this.registry.byRorId(normalizeRorId(rorId));
  }

  /** Best ROR match for an extracted candidate, or null (then it is removed). */
  async match(identity: CandidateIdentity): Promise<RorMatch | null> {
    const domainMatch = await this.matchByDomain(identity);
    if (domainMatch) return domainMatch;
    const fullName = await this.matchFullName(identity);
    if (fullName !== undefined) return fullName;
    const exact = await this.matchByName(identity);
    if (exact !== undefined) return exact;
    return this.matchFuzzy(identity);
  }

  private chooseEntry(entries: NameEntry[], identity: CandidateIdentity): RorMatch | null {
    const countryFiltered = entries.filter((entry) => countryMatches(entry.record, identity));
    if (countryFiltered.length === 0) return null;

    const bestReason = new Map<UniversityRecord, NameEntry['reason']>();
    const priority: Record<NameEntry['reason'], number> = { name: 3, alias: 2, acronym: 1 };
    for (const entry of countryFiltered) {
      const current = bestReason.get(entry.record);
      if (!current || priority[entry.reason] > priority[current]) {
        bestReason.set(entry.record, entry.reason);
      }
    }
    if (bestReason.size === 1) {
      const [record, reason] = [...bestReason.entries()][0]!;
      return {
        record,
        score: reason === 'name' ? 1 : 0.97,
        reason,
      };
    }
    const names = [...bestReason.entries()].filter(([, reason]) => reason === 'name');
    if (names.length === 1) {
      return { record: names[0]![0], score: 1, reason: 'name' };
    }
    // Ambiguous in this country: never guess.
    return null;
  }

  /** Exact match against the full name/alias/acronym, before stopword removal. */
  private async matchFullName(identity: CandidateIdentity): Promise<RorMatch | null | undefined> {
    const key = normalizeText(identity.name);
    if (!key) return undefined;
    const entries = await this.registry.fullNameEntries(key);
    if (entries.length === 0) return undefined;
    return this.chooseEntry(entries, identity);
  }

  private async matchByName(identity: CandidateIdentity): Promise<RorMatch | null | undefined> {
    const key = normalizedName(identity.name);
    if (!key) return undefined;
    const entries = await this.registry.nameEntries(key);
    if (entries.length === 0) return undefined;
    return this.chooseEntry(entries, identity);
  }

  private domainScore(
    record: RegistryCandidate,
    label: string,
    domain: string,
    identity: CandidateIdentity,
  ): number {
    let score = countryMatches(record, identity) ? 0.5 : 0;
    const firstDomain = record.domains[0]
      ? domainCandidates(record.domains[0].toLowerCase())[0]
      : null;
    if (firstDomain && domainCandidates(firstDomain).includes(domain)) score += 3;

    if (record.acronyms.some((acronym) => normalizeText(acronym) === label)) score += 4;

    const recordTokens = new Set<string>([
      ...nameTokens(record.name),
      ...record.aliases.flatMap((alias) => nameTokens(alias)),
      ...record.acronyms.map((acronym) => normalizeText(acronym)).filter(Boolean),
    ]);
    if (recordTokens.has(label)) score += 3;
    if (label.length >= 2) {
      for (const token of recordTokens) {
        if (token.length >= 3 && (token.startsWith(label) || label.startsWith(token))) {
          score += 2;
          break;
        }
      }
    }

    if (looksLikeMain(record)) score += 2;
    if (looksLikeUnit(record)) score -= 4;

    const websiteHost = record.website ? hostOf(record.website) : null;
    if (websiteHost && domainCandidates(websiteHost).includes(domain)) score += 2;
    return score;
  }

  private pickDomainRecord(
    records: RegistryCandidate[],
    identity: CandidateIdentity,
    domain: string,
  ): RegistryCandidate | null {
    const countryFiltered = records.filter((record) => countryMatches(record, identity));
    const pool = countryFiltered.length > 0 ? countryFiltered : records;
    if (pool.length === 1) return pool[0] ?? null;

    const fullKey = normalizeText(identity.name);
    if (fullKey) {
      const exact = pool.filter((record) =>
        [record.name, ...record.aliases, ...record.acronyms].some(
          (value) => normalizeText(value) === fullKey,
        ),
      );
      if (exact.length === 1) return exact[0] ?? null;
    }

    const label = domainLabel(domain);
    const scored = pool
      .map((record) => ({
        record,
        score: this.domainScore(record, label, domain, identity),
      }))
      .sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (!top || top.score <= 0) return null;
    const second = scored[1];
    if (second && top.score - second.score < 0.5) return null;
    return top.record;
  }

  private async matchByDomain(identity: CandidateIdentity): Promise<RorMatch | null> {
    for (const sourceUrl of identity.sourceUrls ?? []) {
      const host = hostOf(sourceUrl);
      if (!host) continue;
      const candidates = domainCandidates(host);
      const records = await this.registry.domainRecords(candidates);
      if (records.length === 0) continue;
      const registrable = candidates[candidates.length - 1] ?? host;
      const picked = this.pickDomainRecord(records, identity, registrable);
      if (!picked) continue;
      const record = await this.registry.byRorId(picked.ror_id);
      if (record) return { record, score: 0.99, reason: 'domain' };
    }
    return null;
  }

  private async matchFuzzy(identity: CandidateIdentity): Promise<RorMatch | null> {
    const candidateTokens = nameTokens(identity.name);
    if (candidateTokens.length === 0) return null;

    let pool = await this.registry.tokenRecords(candidateTokens);
    if (pool.length === 0) {
      const code = identity.country?.trim().toUpperCase() ?? '';
      if (/^[A-Z]{2}$/.test(code)) pool = await this.registry.countryRecords(code);
    }

    const scored: { record: RegistryCandidate; score: number; reason: RorMatch['reason'] }[] = [];
    for (const record of pool) {
      if (!countryMatches(record, identity)) continue;
      const names = [record.name, ...(record.aliases ?? [])];
      let best = 0;
      for (const name of names) best = Math.max(best, nameSimilarity(identity.name, name));
      for (const acronym of record.acronyms ?? []) {
        const a = normalizeText(acronym);
        const b = normalizeText(identity.name);
        if (a && (a === b || (a.length >= 3 && b === a))) best = Math.max(best, 0.98);
      }
      if (best > 0) {
        scored.push({
          record,
          score: best,
          reason: best >= 0.98 ? 'acronym' : 'fuzzy',
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (!top) return null;
    if (top.score < ROR_FUZZY_THRESHOLD) return null;
    const second = scored[1];
    if (second && top.score - second.score < ROR_FUZZY_MARGIN) return null;
    const record = await this.registry.byRorId(top.record.ror_id);
    if (!record) return null;
    return { record, score: top.score, reason: top.reason };
  }

  /** Exposed for tests and debugging. */
  async findByName(name: string, country?: string): Promise<UniversityRecord | null> {
    return (await this.match({ name, country }))?.record ?? null;
  }
}

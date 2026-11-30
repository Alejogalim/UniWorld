/**
 * Parcoursup cartographie source adapter (plan W2.B2, France).
 *
 * The French Ministry of Higher Education publishes every Parcoursup formation as an open dataset
 * on data.education.gouv.fr (Opendatasoft v2.1). It is the national register for what a French
 * post-bac applicant can actually apply to, so it beats Bachelorsportal's 389 French listings.
 *
 * Endpoint (verified live 2026-11-30, no key, no rate-limit headers):
 * `GET https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-esr-cartographie_formations_parcoursup/records`
 * with `where`, `select`, `limit` (max 100) and `offset`. Session `annee="2026"` = the 2026/2027
 * campaign, 25,793 formations.
 *
 * Licence: the dataset metadata reports `license: "Licence Ouverte v2.0 (Etalab)"` (checked via the
 * Opendatasoft catalog API on 2026-11-30) — open reuse including commercial, with attribution,
 * which `PARCOURSUP_CREDIT` carries.
 *
 * What is intentionally NOT here:
 * - **Tuition.** Parcoursup does not publish fees. The task is explicit: it is not added from
 *   CountryRules here, so `tuition` stays undefined unless a row states it (none does).
 * - **BTS, CPGE, DEUST, DUT and the other post-bac diplomas that are not bachelor level.** They are
 *   filtered out by an allowlist of `tf` values rather than a denylist, so a new formation type the
 *   Ministry adds cannot silently leak into bachelor results. The allowlist and the reasoning per
 *   type are in `PARCOURSUP_BACHELOR_TYPES`.
 * - **Duration.** The dataset has no duration field; `PARCOURSUP_DURATION_MONTHS` holds the national
 *   length of each diploma (a licence is 180 ECTS / 6 semesters by the 2018 licence arrêté, a BUT is
 *   180 ECTS, a DCG is 3 years, an engineering or business school diploma is 5 years). Only types
 *   with a fixed national length get a value.
 */
import type { FetchPort, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { hashString, stableKey, type SourceCache } from './cache';
import { MemorySourceCache, sqliteSourceCache } from './cache';
import { frKeywords, matchIscedf } from './iscedf';
import {
  asShown,
  finish,
  scopeCovers,
  serveCached,
  storeListing,
  stripTrailingParenthetical,
  throwIfAborted,
} from './shared';

export const PARCOURSUP_SOURCE = 'parcoursup' as const;
export const PARCOURSUP_CREDIT =
  'Programme data from Parcoursup (French Ministry of Higher Education)';
export const PARCOURSUP_RECORDS_URL =
  'https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-esr-cartographie_formations_parcoursup/records';
export const PARCOURSUP_SESSION = '2026';
export const PARCOURSUP_PAGE_SIZE = 100;
export const PARCOURSUP_MAX_ROWS = 100;

/** Fields requested from the API; the full record also carries GPS, dataviz links and ids we never show. */
export const PARCOURSUP_SELECT =
  'nm,nmc,fl,commune,region,etab_nom,etab_url,fiche,tc,tf,gta,amg,app';

/**
 * `tf` values that lead to a bachelor-level qualification (licence, BUT, or a post-bac school
 * diploma that starts at bachelor level), most common first — the first match also names `degree`.
 *
 * Excluded, with the reason:
 * - `BTS - BTSA - BTSM`, `CPGE`, `Certificats de spécialisation et FCIL`, `Mentions
 *   complémentaires`, `Formations préparatoires à l'enseignement supérieur`, `Formations
 *   professionnelles`, `Formations aux métiers de l'hôtellerie restauration`, `Formations aux
 *   métiers des armées`: two years or less, or not a higher-education degree.
 * - `DEUST`, `DUT`: bac+2 diplomas, below bachelor level (DUT is the predecessor of BUT, which is
 *   bac+3 and is included).
 * - `Diplômes d'université ou d'établissement`: university-internal diplomas, not national degrees.
 * - `Formations diplômantes du travail social`, `Formations aux métiers du sport`: mixed levels
 *   (state diplomas from bac to bac+3 and BPJEPS), so they cannot be classified deterministically.
 * - `Formations des écoles nationales vétérinaires`, `Formations des écoles vétérinaires`: entry is
 *   by competitive exam after two years of higher education, not a post-bac bachelor programme.
 */
export const PARCOURSUP_BACHELOR_TYPES = [
  'Licence',
  'Licence sélective',
  'BUT',
  'Licence professionnelle',
  "Formations des écoles d'ingénieurs",
  "Formations des écoles de commerce et de management",
  'Etudes de santé',
  "Formations d'art, de design et du spectacle vivant",
  'Formations d\'architecture, du paysage et du patrimoine',
  'Sciences Po - Instituts d\'études politiques',
  'C.M.I - Cursus Master en Ingénierie',
  'I.A.E - Instituts d\'administration des entreprises',
  'LPE - Licence Professorat des Ecoles',
  'DCG',
] as const;

/** Short degree label per `tf` value, in the order the label is chosen. */
export const PARCOURSUP_DEGREE: Record<string, string> = {
  Licence: 'Licence',
  'Licence sélective': 'Licence (selective)',
  'Licence professionnelle': 'Licence professionnelle',
  BUT: 'BUT',
  "Formations des écoles d'ingénieurs": "Diplôme d'ingénieur",
  'Formations des écoles de commerce et de management': "Diplôme d'école de commerce",
  'Etudes de santé': 'Études de santé',
  "Formations d'art, de design et du spectacle vivant": "Diplôme d'art",
  "Formations d'architecture, du paysage et du patrimoine": "Diplôme d'architecture",
  "Sciences Po - Instituts d'études politiques": 'Diplôme de Sciences Po',
  'C.M.I - Cursus Master en Ingénierie': 'C.M.I. (master en ingénierie)',
  'I.A.E - Instituts d\'administration des entreprises': 'Licence (IAE)',
  'LPE - Licence Professorat des Ecoles': 'Licence (professorat des écoles)',
  DCG: 'DCG',
};

/** National length per `tf` value; only types with a fixed length are listed. */
export const PARCOURSUP_DURATION_MONTHS: Record<string, number> = {
  Licence: 36,
  'Licence sélective': 36,
  BUT: 36,
  'Licence professionnelle': 12,
  "Formations des écoles d'ingénieurs": 60,
  'Formations des écoles de commerce et de management': 60,
  'Etudes de santé': 12,
  "Formations d'art, de design et du spectacle vivant": 36,
  "Formations d'architecture, du paysage et du patrimoine": 60,
  "Sciences Po - Instituts d'études politiques": 60,
  'C.M.I - Cursus Master en Ingénierie': 60,
  "I.A.E - Instituts d'administration des entreprises": 36,
  'LPE - Licence Professorat des Ecoles': 36,
  DCG: 36,
};

// ---------------------------------------------------------------- API shapes

export interface ParcoursupRecord {
  nm?: string[] | null; // long name(s)
  nmc?: string | null; // short name
  fl?: string[] | null; // mentions / specialities, e.g. "L1 - Informatique"
  etab_nom?: string | null;
  etab_url?: string | null;
  fiche?: string | null;
  tc?: string | null; // establishment types
  tf?: string[] | null; // formation types
  commune?: string | null;
  region?: string | null;
  gta?: string | null; // Parcoursup formation code
  amg?: string[] | null; // teaching arrangements (presentiel / distance)
  app?: string | null; // apprenticeship
}

export interface ParcoursupPayload {
  total_count?: number;
  results?: ParcoursupRecord[];
}

// ---------------------------------------------------------------- query building

function escapeOdsql(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * ODSQL `where` for one query. The formation-type allowlist and the session are always applied;
 * the field clause is a disjunction of `search()` calls over the mention (`fl`) and the long name
 * (`nm`), because a double licence lists only one mention while its name carries the other subject.
 */
export function parcoursupWhere(query: ProgrammeQuery): string {
  const types = PARCOURSUP_BACHELOR_TYPES.map((t) => `"${escapeOdsql(t)}"`).join(',');
  const clauses = [`annee="${PARCOURSUP_SESSION}"`, `tf in (${types})`];
  const keywords = frKeywords(matchIscedf(query.fieldOfStudy));
  if (keywords.length > 0) {
    const searches = keywords
      .flatMap((keyword) => [`search(fl, "${escapeOdsql(keyword)}")`, `search(nm, "${escapeOdsql(keyword)}")`])
      .join(' or ');
    clauses.push(`(${searches})`);
  }
  return clauses.join(' and ');
}

export function parcoursupUrl(query: ProgrammeQuery, offset = 0, limit = PARCOURSUP_PAGE_SIZE): string {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    select: PARCOURSUP_SELECT,
    where: parcoursupWhere(query),
  });
  return `${PARCOURSUP_RECORDS_URL}?${params.toString()}`;
}

/** Cache identity: the session, the field codes and the scope (the type allowlist is constant). */
export function parcoursupCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      session: PARCOURSUP_SESSION,
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      fields: matchIscedf(query.fieldOfStudy),
    }),
  );
}

// ---------------------------------------------------------------- row mapping

const MENTION_PREFIX = /^(l[1-3]|but ?[1-3]?|dn ?made ?[1-3]?|cupge|cpge|cpes)\s*-\s*/i;

/** "L1 - Informatique" → "Informatique"; "BUT - Cybersécurité" → "Cybersécurité". */
export function mentionLabel(mention: string): string {
  return mention.replace(MENTION_PREFIX, '').replace(/\s+/g, ' ').trim();
}

export function degreeFromTypes(types: string[] | null | undefined): string | undefined {
  if (!types) return undefined;
  for (const type of PARCOURSUP_BACHELOR_TYPES) {
    if (types.includes(type)) return PARCOURSUP_DEGREE[type] ?? type;
  }
  return undefined;
}

export function durationFromTypes(types: string[] | null | undefined): number | undefined {
  if (!types) return undefined;
  for (const type of PARCOURSUP_BACHELOR_TYPES) {
    if (types.includes(type)) return PARCOURSUP_DURATION_MONTHS[type];
  }
  return undefined;
}

export function attendanceFromArrangements(
  arrangements: string[] | null | undefined,
): ProgrammeRow['attendance'] {
  if (!arrangements || arrangements.length === 0) return undefined;
  const text = arrangements.join(' ').toLowerCase();
  if (/entièrement à distance|entierement a distance|100 ?% à distance/.test(text)) return 'online';
  if (/partiellement à distance|partiellement a distance|hybride/.test(text)) return 'blended';
  if (/présentiel|presentiel/.test(text)) return 'on_campus';
  return undefined;
}

function cleanTitle(record: ParcoursupRecord): string {
  const long = record.nm?.[0] ?? record.nmc ?? '';
  return long.replace(/\s+/g, ' ').replace(/\s*[-–—]\s*$/, '').trim();
}

export interface ParcoursupContext {
  fetchedAt: string;
}

/** Maps one record; null when the row cannot be identified or is outside the country. */
export function mapParcoursupRecord(
  record: ParcoursupRecord,
  ctx: ParcoursupContext,
): ProgrammeRow | null {
  const key = (record.gta ?? '').trim();
  const title = cleanTitle(record);
  if (!key || !title) return null;
  const url = asShown(record.fiche) ?? asShown(record.etab_url);
  if (!url) return null;
  const types = record.tf ?? [];
  const fields: string[] = [];
  for (const mention of record.fl ?? []) {
    const label = mentionLabel(mention);
    if (label && !fields.includes(label)) fields.push(label);
  }
  return {
    source: PARCOURSUP_SOURCE,
    sourceKey: key,
    sourceUrl: url,
    title,
    degree: degreeFromTypes(types),
    university: {
      name: stripTrailingParenthetical(record.etab_nom ?? ''),
      sourceUrl: asShown(record.etab_url),
    },
    countryCode: 'FR',
    city: asShown(record.commune),
    fields,
    // No tuition: Parcoursup does not publish fees (see the header).
    durationMonths: durationFromTypes(types),
    // French public post-bac programmes are taught in French; the dataset has no language field.
    languages: ['fr'],
    attendance: attendanceFromArrangements(record.amg),
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface ParcoursupOptions {
  cache?: SourceCache;
  now?: () => number;
}

export function createParcoursupAdapter(options: ParcoursupOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const now = options.now ?? Date.now;

  return {
    id: PARCOURSUP_SOURCE,
    countries: ['FR'],
    credit: PARCOURSUP_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'FR', 'Europe')) {
        return { rows: [], total: 0, truncated: false };
      }
      const hash = parcoursupCacheHash(query);
      const nowMs = now();

      const cached = await serveCached(PARCOURSUP_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const fetchedAt = new Date(nowMs).toISOString();
      const response = await fetch.http(parcoursupUrl(query), {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: opts.signal,
      });
      if (response.status !== 200) {
        throw new Error(`Parcoursup cartographie failed (${response.status})`);
      }
      let payload: ParcoursupPayload;
      try {
        payload = JSON.parse(response.text) as ParcoursupPayload;
      } catch {
        throw new Error('Parcoursup cartographie returned invalid JSON');
      }
      const records = Array.isArray(payload.results) ? payload.results : [];
      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      for (const record of records) {
        if (rows.length >= PARCOURSUP_MAX_ROWS) break;
        const mapped = mapParcoursupRecord(record, { fetchedAt });
        if (!mapped || seen.has(mapped.sourceKey)) continue;
        seen.add(mapped.sourceKey);
        rows.push(mapped);
      }
      const sourceTotal =
        typeof payload.total_count === 'number' ? payload.total_count : rows.length;

      await storeListing(PARCOURSUP_SOURCE, hash, cache, rows, sourceTotal, fetchedAt);
      const result = finish(rows, sourceTotal, sourceTotal > rows.length, query);
      for (const row of result.rows) opts.onRow?.(row);
      return result;
    },
  };
}

export const parcoursup: SourceAdapter = createParcoursupAdapter({ cache: sqliteSourceCache });

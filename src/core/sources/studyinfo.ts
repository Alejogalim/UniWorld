/**
 * Studyinfo (Opintopolku / Konfo) source adapter (plan W2.B2, Finland).
 *
 * Studyinfo is the Finnish national study-info service run by the Finnish National Agency for
 * Education; Konfo's open JSON API exposes the whole national register of degree programmes and
 * their implementations (`toteutukset`), which is why it beats Bachelorsportal's 191 Finnish rows.
 *
 * Endpoint (verified live 2026-11-30, no key):
 * `GET https://opintopolku.fi/konfo-backend/external/search/toteutukset-koulutuksittain`
 * — implementations grouped by programme, with the provider name and the municipalities. Parameter
 * names and the `KonfoKoulutustyyppi` enum were read from the service's own OpenAPI document
 * (`/konfo-backend/swagger.yaml`, the spec behind `/konfo-backend/redoc/index.html`).
 *
 * Level filter: `kandi` (university bachelor), `kandi-ja-maisteri` (integrated 3+2 entry
 * programme) and `amk-alempi` (UAS bachelor). `amk` is NOT used because it also returns
 * `amk-ylempi` master's degrees (791 ≈ 220 lower + 574 upper); `maisteri`, `tohtori`,
 * `amk-ylempi`, `yo` and the open/individual course types are excluded.
 *
 * Language filter: `opetuskieli=oppilaitoksenopetuskieli_N` with N from
 * `/external/search/filters` — 1 Finnish, 2 Swedish, 3 Finnish/Swedish, 4 English, 5 Sami, 9 Other.
 * Only the languages the student listed are sent, so Finnish-taught programmes are kept for a
 * Finnish speaker and dropped for an English-only one.
 *
 * Granularity: one row per `toteutus` (a programme at one provider and campus), because that is
 * what a student applies to and it carries the city. The API's `total` counts programmes
 * (`koulutukset`), not implementations, so it is pulled up to the row count and `truncated` says
 * whether the row cap cut the list.
 *
 * Licence: data published by the Finnish National Agency for Education; the Konfo API itself is
 * documented as EUPL 1.2 and attribution is carried in `STUDYINFO_CREDIT`.
 */
import type { FetchPort, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { MemorySourceCache, hashString, sqliteSourceCache, stableKey, type SourceCache } from './cache';
import { fieldLabelsFor, fiKoulutusala, matchIscedf } from './iscedf';
import {
  finish,
  scopeCovers,
  serveCached,
  storeListing,
  throwIfAborted,
} from './shared';

export const STUDYINFO_SOURCE = 'studyinfo' as const;
export const STUDYINFO_CREDIT =
  'Programme data from Studyinfo (Finnish National Agency for Education)';
export const STUDYINFO_URL =
  'https://opintopolku.fi/konfo-backend/external/search/toteutukset-koulutuksittain';
export const STUDYINFO_LEVELS = ['kandi', 'kandi-ja-maisteri', 'amk-alempi'] as const;
export const STUDYINFO_PAGE_SIZE = 25;
export const STUDYINFO_MAX_PAGES = 4;
export const STUDYINFO_MAX_ROWS = 100;

/** `opetuskieli` koodiUri per language the Finder may pass. */
export const STUDYINFO_LANGUAGES: Record<string, string> = {
  fi: 'oppilaitoksenopetuskieli_1',
  sv: 'oppilaitoksenopetuskieli_2',
  en: 'oppilaitoksenopetuskieli_4',
  se: 'oppilaitoksenopetuskieli_5',
};

/**
 * The API reports the type it stored, which for the UAS lower degree is plain `amk` (the
 * `amk-alempi` value is what the *filter* takes), so both labels are mapped.
 */
const DEGREE_LABEL: Record<string, string> = {
  kandi: 'Bachelor',
  'kandi-ja-maisteri': 'Bachelor + Master (integrated)',
  'amk-alempi': 'Bachelor (UAS)',
  amk: 'Bachelor (UAS)',
};

// ---------------------------------------------------------------- API shapes

export interface LocalizedText {
  fi?: string | null;
  sv?: string | null;
  en?: string | null;
}

export interface StudyinfoKunta {
  koodiUri?: string;
  nimi?: LocalizedText;
}

export interface StudyinfoToteutus {
  toteutusOid?: string;
  toteutusNimi?: LocalizedText;
  oppilaitosOid?: string;
  oppilaitosNimi?: LocalizedText;
  kunnat?: StudyinfoKunta[];
}

export interface StudyinfoHit {
  oid?: string;
  nimi?: LocalizedText;
  koulutustyyppi?: string;
  opintojenLaajuusNumero?: number | null;
  koulutukset?: Array<{ koodiUri?: string; nimi?: LocalizedText }>;
  tutkintonimikkeet?: Array<{ koodiUri?: string; nimi?: LocalizedText }>;
  toteutukset?: StudyinfoToteutus[];
}

export interface StudyinfoPayload {
  total?: number;
  hits?: StudyinfoHit[];
}

// ---------------------------------------------------------------- query building

/** Languages present in the query, mapped to `opetuskieli` codes (order kept, deduped). */
export function studyinfoLanguages(query: ProgrammeQuery): string[] {
  const codes: string[] = [];
  for (const language of query.languages ?? []) {
    const code = STUDYINFO_LANGUAGES[language.toLowerCase()];
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

export function studyinfoUrl(query: ProgrammeQuery, page = 1): string {
  const params = new URLSearchParams({
    lng: 'en',
    page: String(page),
    size: String(STUDYINFO_PAGE_SIZE),
    koulutustyyppi: STUDYINFO_LEVELS.join(','),
  });
  const fields = fiKoulutusala(matchIscedf(query.fieldOfStudy));
  if (fields.length > 0) params.set('koulutusala', fields.join(','));
  const languages = studyinfoLanguages(query);
  if (languages.length > 0) params.set('opetuskieli', languages.join(','));
  return `${STUDYINFO_URL}?${params.toString()}`;
}

export function studyinfoCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      source: STUDYINFO_SOURCE,
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      fields: matchIscedf(query.fieldOfStudy),
      languages: studyinfoLanguages(query),
    }),
  );
}

// ---------------------------------------------------------------- row mapping

/**
 * English, then Finnish (the original language of the register), then Swedish — the API fills some
 * labels only in some languages, and a municipality's Swedish name ("Vanda") is not the one a
 * Finnish address uses.
 */
export function localized(text: LocalizedText | null | undefined): string | undefined {
  const value = text?.en?.trim() || text?.fi?.trim() || text?.sv?.trim();
  return value ? value.replace(/\s+/g, ' ').trim() : undefined;
}

/** 210 ECTS → 42 months: Finnish degrees are 60 ECTS per academic year. */
export function monthsFromCredits(credits: number | null | undefined): number | undefined {
  if (typeof credits !== 'number' || !Number.isFinite(credits) || credits <= 0) return undefined;
  return Math.round((credits / 60) * 12);
}

export function studyinfoDuration(hit: StudyinfoHit): number | undefined {
  // An integrated 3+2 programme's credits cover the master's too, so its bachelor length is not
  // published here; leave it undefined instead of reporting five years for a bachelor entry.
  if (hit.koulutustyyppi === 'kandi-ja-maisteri') return undefined;
  return monthsFromCredits(hit.opintojenLaajuusNumero);
}

export interface StudyinfoContext {
  fetchedAt: string;
  fields: string[];
}

/** One row per implementation; null when the implementation has no id. */
export function mapStudyinfoToteutus(
  hit: StudyinfoHit,
  toteutus: StudyinfoToteutus,
  ctx: StudyinfoContext,
): ProgrammeRow | null {
  const key = toteutus.toteutusOid ?? '';
  if (!key) return null;
  const title =
    localized(hit.nimi) ??
    localized(hit.koulutukset?.[0]?.nimi) ??
    localized(toteutus.toteutusNimi);
  if (!title) return null;
  const city = toteutus.kunnat?.map((k) => localized(k.nimi)).find((name) => name !== undefined);
  const university = localized(toteutus.oppilaitosNimi);
  return {
    source: STUDYINFO_SOURCE,
    sourceKey: key,
    sourceUrl: `https://opintopolku.fi/konfo/en/toteutus/${key}`,
    title,
    degree: hit.koulutustyyppi ? DEGREE_LABEL[hit.koulutustyyppi] : undefined,
    university: { name: university ?? '' },
    countryCode: 'FI',
    city,
    fields: ctx.fields,
    // Studyinfo's search response does not carry fees; tuition is not invented here.
    durationMonths: studyinfoDuration(hit),
    languages: undefined,
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface StudyinfoOptions {
  cache?: SourceCache;
  now?: () => number;
}

export function createStudyinfoAdapter(options: StudyinfoOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const now = options.now ?? Date.now;

  return {
    id: STUDYINFO_SOURCE,
    countries: ['FI'],
    credit: STUDYINFO_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'FI', 'Europe')) {
        return { rows: [], total: 0, truncated: false };
      }
      const hash = studyinfoCacheHash(query);
      const nowMs = now();

      const cached = await serveCached(STUDYINFO_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const fetchedAt = new Date(nowMs).toISOString();
      const ctx: StudyinfoContext = {
        fetchedAt,
        fields: fieldLabelsFor(matchIscedf(query.fieldOfStudy), query.fieldOfStudy),
      };
      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      let sourceTotal = 0;
      // The register's own paging decides truncation: a short page means every programme was read.
      let exhausted = false;

      for (let page = 1; page <= STUDYINFO_MAX_PAGES && rows.length < STUDYINFO_MAX_ROWS; page += 1) {
        throwIfAborted(opts.signal);
        const response = await fetch.http(studyinfoUrl(query, page), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: opts.signal,
        });
        if (response.status !== 200) {
          throw new Error(`Studyinfo search failed (${response.status})`);
        }
        let payload: StudyinfoPayload;
        try {
          payload = JSON.parse(response.text) as StudyinfoPayload;
        } catch {
          throw new Error('Studyinfo search returned invalid JSON');
        }
        if (typeof payload.total === 'number') sourceTotal = Math.max(sourceTotal, payload.total);
        const hits = Array.isArray(payload.hits) ? payload.hits : [];
        if (hits.length === 0) {
          exhausted = true;
          break;
        }
        for (const hit of hits) {
          for (const toteutus of hit.toteutukset ?? []) {
            if (rows.length >= STUDYINFO_MAX_ROWS) break;
            const mapped = mapStudyinfoToteutus(hit, toteutus, ctx);
            if (!mapped || seen.has(mapped.sourceKey)) continue;
            seen.add(mapped.sourceKey);
            rows.push(mapped);
          }
          if (rows.length >= STUDYINFO_MAX_ROWS) break;
        }
        // A short page is the last page.
        if (hits.length < STUDYINFO_PAGE_SIZE) {
          exhausted = true;
          break;
        }
      }

      // `total` counts programmes (`koulutukset`) while rows are implementations (`toteutukset`),
      // so it is pulled up to the row count; when the row cap cut the list it is a lower bound and
      // `truncated` says so.
      sourceTotal = Math.max(sourceTotal, rows.length);
      await storeListing(STUDYINFO_SOURCE, hash, cache, rows, sourceTotal, fetchedAt);
      const truncated = !exhausted || rows.length >= STUDYINFO_MAX_ROWS;
      const result = finish(rows, sourceTotal, truncated, query);
      for (const row of result.rows) opts.onRow?.(row);
      return result;
    },
  };
}

export const studyinfo: SourceAdapter = createStudyinfoAdapter({ cache: sqliteSourceCache });

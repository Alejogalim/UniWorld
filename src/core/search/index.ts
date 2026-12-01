/**
 * Source-first Finder (plan W3.A).
 *
 * `SearchInput` → one `ProgrammeQuery` per pass → every routed source for the scope in parallel
 * (pacing lives in Rust) → rows stream as they arrive → `mergeListings` dedupe → local filters
 * (spoken languages, free-for-this-student from CountryRules) → one optional `rank` AI call.
 *
 * It always shows real rows: there is no "verified enough" gate. A narrow query that returns
 * nothing is widened once (degree keywords dropped, then the neighbouring countries of the same
 * continent), and the stage event says so.
 */
import type {
  FetchPort,
  ProgrammeQuery,
  ProgrammeRow,
  ProgrammeSearchEvent,
  Profile,
  RankedProgramme,
  SearchInput,
  SourceAdapter,
  SourceId,
} from '../contracts';
import type { CoreDeps, Logger } from '../ports';
import { studentLevel, speaksAtB2 } from '../grounding/languages';
import { BP_COUNTRIES, countryByCode, countryCodesForContinent } from '../sources/countries';
import {
  COUNTRY_ROUTES,
  mergeListings,
  programmeKey,
  sourcesFor,
  type MergeInput,
  type MergedRow,
} from '../sources/routing';
import type { TokenUsage } from '../ai/types';
import { deriveFields } from './fields';
import { feeInfoFor, type RulesCache } from './fees';
import { aiRank, applyAdjustments, RANK_TOP_ROWS, type RankResult } from './rank';
import { careerFit, costFit, languageFitScore, overallOf, templateWhyFits } from './score';

export interface SearchEngineOptions {
  deps: CoreDeps;
  fetch: FetchPort;
  /** Test seam: the routing table, otherwise `sourcesFor()`. */
  route?: (countryCode: string) => SourceAdapter[];
  logger?: Logger;
  /** Token/cost accounting for the live smoke script. */
  onAiUsage?: (usage: TokenUsage) => void;
}

export interface SearchEngine {
  search(
    input: SearchInput,
    onEvent: (event: ProgrammeSearchEvent) => void,
    opts?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<void>;
}

const PREVIEW_LIMIT = 200;
const PREVIEW_MIN_MS = 80;

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

function scopeCodes(scope: ProgrammeQuery['scope']): string[] {
  if (scope.kind === 'countries') return scope.codes.map((code) => code.trim().toUpperCase()).filter(Boolean);
  if (scope.kind === 'continent') return countryCodesForContinent(scope.continent);
  return BP_COUNTRIES.map((country) => country.code);
}

/** Route priority of a source inside a country: 0 is the register we keep the row from. */
function priorityFor(source: SourceId, countryCode: string): number {
  const route = COUNTRY_ROUTES[countryCode.trim().toUpperCase()] ?? ['bachelorsportal'];
  const index = route.indexOf(source);
  return index < 0 ? route.length : index;
}

/** Dedupe inside one country, with the highest-priority source's row kept verbatim. */
function mergeByCountry(lists: MergeInput[]): MergedRow[] {
  const countries = [
    ...new Set(lists.flatMap((list) => list.rows.map((row) => row.countryCode.trim().toUpperCase()))),
  ];
  const merged: MergedRow[] = [];
  for (const country of countries) {
    const slices: MergeInput[] = lists
      .map((list) => ({
        source: list.source,
        rows: list.rows.filter((row) => row.countryCode.trim().toUpperCase() === country),
        total: 0,
        truncated: false,
      }))
      .filter((slice) => slice.rows.length > 0)
      .sort((a, b) => priorityFor(a.source, country) - priorityFor(b.source, country));
    merged.push(...mergeListings(slices).rows);
  }
  return merged;
}

function languageAllowed(
  row: ProgrammeRow,
  profile: Profile | null,
  filters: SearchInput['filters'],
): boolean {
  if (!filters.spokenLanguagesOnly || filters.includeNeedToLearn) return true;
  const languages = row.languages ?? [];
  if (languages.length === 0) return true; // the source published none
  return languages.some((lang) => {
    const level = profile ? studentLevel(profile, lang) : null;
    return speaksAtB2(level);
  });
}

export function createSearchEngine(options: SearchEngineOptions): SearchEngine {
  const route = options.route ?? sourcesFor;

  return {
    async search(input, onEvent, opts = {}) {
      const signal = opts.signal;
      const started = Date.now();
      const emit = (event: ProgrammeSearchEvent) => {
        try {
          onEvent(event);
        } catch {
          // A UI listener must never break the search.
        }
      };

      try {
        const profile = await options.deps.profile.get();
        emit({ type: 'stage', stage: 'sources' });

        const derived = await deriveFields(input, profile, {
          deps: options.deps,
          signal,
          logger: options.logger,
          onUsage: options.onAiUsage,
        });
        let aiCalls = derived.aiCalls;
        if (signal?.aborted) throw abortError();

        const wanted = [
          ...derived.fieldOfStudy,
          ...derived.degreeKeywords,
          ...(input.degreeKeywords ?? []),
          ...input.careers,
        ].filter(Boolean);

        const feeCache: RulesCache = new Map();
        const usedSources = new Set<SourceId>();
        const rankedOf = (merged: MergedRow[]): RankedProgramme[] => {
          const ranked: RankedProgramme[] = [];
          for (const entry of merged) {
            const info = feeInfoFor(entry.row, profile, feeCache);
            if (input.filters.tuitionFreeOnly && info.free !== true) continue;
            if (!languageAllowed(entry.row, profile, input.filters)) continue;
            const fit = {
              career: careerFit(entry.row, wanted),
              language: languageFitScore(profile, entry.row),
              cost: costFit(profile, entry.row, info.free),
            };
            ranked.push({
              row: entry.row,
              links: entry.links,
              feeStatus: info.feeStatus,
              free: info.free,
              fit: { ...fit, overall: overallOf(fit, info.free) },
              whyFits: templateWhyFits(profile, entry.row, info.free),
            });
          }
          return ranked.sort((a, b) => b.fit.overall - a.fit.overall);
        };

        // Preview state survives one pass at a time; each pass replaces it.
        let preview = new Map<string, MergedRow>();
        let lastPreviewAt = 0;
        // What is on screen right now: the ranked order reads this as sources keep streaming.
        let liveRanked: RankedProgramme[] = [];
        const rankRun: { promise: Promise<RankResult> | null } = { promise: null };
        // Start on the first page of usable rows instead of waiting for every source: the model
        // ranks the top rows, and rows that arrive later keep their deterministic fit.
        const startRankIfReady = () => {
          if (rankRun.promise || !profile || liveRanked.length < RANK_TOP_ROWS) return;
          rankRun.promise = aiRank(liveRanked, {
            deps: options.deps,
            profile,
            careers: input.careers,
            fieldOfStudy: derived.fieldOfStudy,
            signal,
            logger: options.logger,
            onUsage: options.onAiUsage,
            liveRows: () => liveRanked,
            onUpdate: (rows) => {
              liveRanked = rows;
              emit({ type: 'ranked', rows });
            },
          });
        };
        const flushPreview = (force = false) => {
          const now = Date.now();
          if (!force && now - lastPreviewAt < PREVIEW_MIN_MS) return;
          lastPreviewAt = now;
          liveRanked = rankedOf([...preview.values()]);
          // Once the ranking stream owns the list, its updates reorder it; a preview snapshot
          // would flash the deterministic order between two AI items.
          if (!rankRun.promise) emit({ type: 'rows', rows: liveRanked.slice(0, PREVIEW_LIMIT) });
          startRankIfReady();
        };
        const addPreview = (row: ProgrammeRow) => {
          const key = programmeKey(row);
          const existing = preview.get(key);
          if (!existing) {
            preview.set(key, { row, sources: [row.source], links: [] });
            return;
          }
          if (!existing.sources.includes(row.source)) existing.sources.push(row.source);
          if (row.sourceUrl !== existing.row.sourceUrl && !existing.links.some((l) => l.url === row.sourceUrl)) {
            existing.links.push({ source: row.source, url: row.sourceUrl });
          }
          if (priorityFor(row.source, row.countryCode) < priorityFor(existing.row.source, existing.row.countryCode)) {
            const previous = { source: existing.row.source, url: existing.row.sourceUrl };
            existing.row = row;
            existing.links = existing.links.filter((link) => link.url !== row.sourceUrl);
            if (previous.url !== row.sourceUrl && !existing.links.some((link) => link.url === previous.url)) {
              existing.links.push(previous);
            }
          }
        };

        const runPass = async (query: ProgrammeQuery) => {
          const codes = scopeCodes(query.scope);
          const adapters = new Map<SourceId, SourceAdapter>();
          for (const code of codes) for (const adapter of route(code)) adapters.set(adapter.id, adapter);

          preview = new Map();
          lastPreviewAt = 0;
          const lists: MergeInput[] = [];
          let failed = 0;

          await Promise.all(
            [...adapters.values()].map(async (adapter) => {
              usedSources.add(adapter.id);
              try {
                const result = await adapter.list(query, options.fetch, {
                  signal,
                  onRow: (row) => {
                    addPreview(row);
                    flushPreview();
                  },
                });
                for (const row of result.rows) addPreview(row);
                lists.push({
                  source: adapter.id,
                  rows: result.rows,
                  total: result.total,
                  truncated: result.truncated,
                });
                emit({
                  type: 'source',
                  source: adapter.id,
                  credit: adapter.credit,
                  total: result.total,
                  truncated: result.truncated,
                });
              } catch (error) {
                if (signal?.aborted) throw error;
                failed += 1;
                options.logger?.warn?.(
                  `${adapter.id} failed: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }),
          );

          flushPreview(true);
          if (signal?.aborted) throw abortError();
          return { lists, merged: mergeByCountry(lists), failed, total: adapters.size };
        };

        const baseQuery: ProgrammeQuery = {
          scope: input.scope,
          fieldOfStudy: derived.fieldOfStudy,
          degreeKeywords: derived.degreeKeywords,
          // Free-only and languages are computed per student below, never by the source.
          freeOnly: false,
        };

        let pass = await runPass(baseQuery);
        if (pass.total > 0 && pass.failed === pass.total) {
          emit({ type: 'error', message: 'Every programme source failed. Check your connection and try again.' });
          return;
        }

        const allLists = [...pass.lists];
        let ranked = rankedOf(pass.merged);

        // A free-only search whose sources returned priced rows is already answered: widening
        // finds more paid rows, never free ones, so the empty state comes straight away.
        const feeOnlyBlocked = (() => {
          if (!input.filters.tuitionFreeOnly) return false;
          let passing = 0;
          let priced = 0;
          for (const entry of pass.merged) {
            if (!languageAllowed(entry.row, profile, input.filters)) return false; // another filter narrowed too
            passing += 1;
            if (feeInfoFor(entry.row, profile, feeCache).free === false) priced += 1;
          }
          return passing > 0 && priced > 0;
        })();

        // Widen once when the narrow query found nothing the student can use.
        if (ranked.length === 0 && !feeOnlyBlocked) {
          emit({ type: 'stage', stage: 'sources' });
          if (baseQuery.degreeKeywords.length > 0) {
            pass = await runPass({ ...baseQuery, degreeKeywords: [] });
            allLists.push(...pass.lists);
            ranked = rankedOf(mergeByCountry(allLists));
          }
          if (ranked.length === 0 && baseQuery.scope.kind === 'countries') {
            const continent = countryByCode(baseQuery.scope.codes[0] ?? '')?.continent ?? null;
            if (continent) {
              emit({ type: 'stage', stage: 'sources' });
              const codes = countryCodesForContinent(continent);
              pass = await runPass({ ...baseQuery, scope: { kind: 'countries', codes } });
              allLists.push(...pass.lists);
              ranked = rankedOf(mergeByCountry(allLists));
            }
          }
        }

        emit({ type: 'stage', stage: 'ranking' });
        // The final list may have grown while the early ranking streamed; keep its adjustments.
        liveRanked = ranked;
        if (rankRun.promise && profile) {
          const result = await rankRun.promise;
          aiCalls += result.aiCalls;
          ranked = applyAdjustments(ranked, result.adjustments, profile);
        } else if (ranked.length > 0 && profile) {
          const result = await aiRank(ranked, {
            deps: options.deps,
            profile,
            careers: input.careers,
            fieldOfStudy: derived.fieldOfStudy,
            signal,
            logger: options.logger,
            onUsage: options.onAiUsage,
            // Every explanation that closes reorders the list on screen, while the rest streams.
            onUpdate: (rows) => emit({ type: 'ranked', rows }),
          });
          ranked = result.rows;
          aiCalls += result.aiCalls;
        }

        emit({ type: 'ranked', rows: ranked });
        emit({
          type: 'done',
          usage: {
            sources: usedSources.size,
            rows: ranked.length,
            aiCalls,
            ms: Date.now() - started,
          },
        });
      } catch (error) {
        if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
        emit({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

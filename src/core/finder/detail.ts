import type { Fact, UniDetail } from '../contracts';
import { AiFormatError, callJson, nextTokenBudget } from '../ai/json';
import { detailPrompt } from '../ai/prompts';
import { createAiClient, pickFinderProvider } from '../ai/index';
import type { AiClient, SearchHit, SearchOptions } from '../ai/types';
import {
  DETAIL_CACHE_TTL_MS,
  DETAIL_ENRICH_PAGES,
  DETAIL_ENRICH_TIMEOUT_MS,
  DETAIL_MAX_CHARS_PER_HIT,
  DETAIL_MAX_HITS,
  DETAIL_MAX_AI_CALLS,
  DETAIL_MAX_TOKENS,
  DETAIL_MAX_TOTAL_CHARS,
  DETAIL_SEARCH_MAX_RESULTS,
  DETAIL_SPARSE_CACHE_TTL_MS,
  DETAIL_SPARSE_MIN_FACTS,
  PAGE_FETCH_TIMEOUT_MS,
} from '../config';
import {
  CitationIndex,
  validateStringArrayFact,
  validateStringFact,
  type FactKind,
} from '../grounding/citationValidator';
import type { RorStore } from '../grounding/rorStore';
import { hostOf, normalizeUrl } from '../normalize';
import type { CoreDeps, Logger } from '../ports';
import { uniDetailAiSchema, type UniDetailAi } from '../schemas';
import {
  enrichHitsWithPages,
  fetchUniversityPages,
  focusText,
  programKeywords,
} from './webFetch';

function emptyFact<T>(checkedAt: string): Fact<T> {
  return { value: null, sourceUrl: null, quote: null, sourceKind: 'third_party', checkedAt };
}

export function emptyDetail(rorId: string, program: string, checkedAt: string): UniDetail {
  return {
    rorId,
    program,
    overview: emptyFact<string>(checkedAt),
    languages: emptyFact<string[]>(checkedAt),
    tuition: emptyFact<string>(checkedAt),
    scholarships: emptyFact<string>(checkedAt),
    deadlines: emptyFact<string>(checkedAt),
    nextDeadline: emptyFact<string>(checkedAt),
    exams: emptyFact<string[]>(checkedAt),
    requirements: emptyFact<string>(checkedAt),
    applyUrl: emptyFact<string>(checkedAt),
    checkedAt,
  };
}

/** How many of the nine facts were found (non-null, non-empty). */
export function foundFactCount(detail: UniDetail): number {
  const facts: Fact<string | string[]>[] = [
    detail.overview,
    detail.languages,
    detail.tuition,
    detail.scholarships,
    detail.deadlines,
    detail.nextDeadline,
    detail.exams,
    detail.requirements,
    detail.applyUrl,
  ];
  return facts.filter(
    (fact) => fact.value !== null && !(Array.isArray(fact.value) && fact.value.length === 0),
  ).length;
}

function isFresh(checkedAt: string, now: Date, ttlMs: number): boolean {
  const timestamp = Date.parse(checkedAt);
  if (!Number.isFinite(timestamp)) return false;
  return now.getTime() - timestamp < ttlMs;
}

function nextDeadlineIsUpcoming(value: string, now: Date): boolean {
  const timestamp = Date.parse(value);
  // An unparseable date is not a verified upcoming deadline; never persist it as "next".
  if (!Number.isFinite(timestamp)) return false;
  return timestamp >= now.getTime() - 24 * 60 * 60 * 1000;
}

/** Plan 39: four focused searches for an international undergraduate applicant. */
export function detailQueries(universityName: string, program: string): string[] {
  return [
    `${universityName} undergraduate ${program} bachelor degree program`,
    `${universityName} undergraduate admissions international first-year applicants application deadlines requirements IELTS TOEFL SAT`,
    `${universityName} undergraduate tuition fees cost of attendance international students`,
    `${universityName} undergraduate scholarships financial aid international students`,
  ];
}

/** Dedupe by canonical URL (first one wins, texts merged), keep order, cap the count. */
export function mergeHits(hits: SearchHit[], maxHits = DETAIL_MAX_HITS): SearchHit[] {
  const byUrl = new Map<string, SearchHit>();
  for (const hit of hits) {
    const key = normalizeUrl(hit.url);
    const existing = byUrl.get(key);
    if (existing) {
      if (hit.text && !existing.text.includes(hit.text)) {
        existing.text = `${existing.text}\n${hit.text}`.trim();
      }
    } else {
      byUrl.set(key, { ...hit });
    }
  }
  return [...byUrl.values()].slice(0, maxHits);
}

/**
 * The exact slicing `sourceBlock` applies, done up front so the prompt and the
 * CitationIndex hold the same text.
 */
export function fitBudget(hits: SearchHit[], maxCharsPerHit: number, maxTotal: number): SearchHit[] {
  const out: SearchHit[] = [];
  let used = 0;
  for (const hit of hits) {
    if (used >= maxTotal) break;
    const text = hit.text.slice(0, Math.max(0, Math.min(maxCharsPerHit, maxTotal - used)));
    used += text.length;
    out.push({ ...hit, text });
  }
  return out;
}

async function searchAll(
  client: AiClient,
  queries: string[],
  options: SearchOptions,
  logger?: Logger,
): Promise<SearchHit[]> {
  const settled = await Promise.allSettled(queries.map((query) => client.search([query], options)));
  const fulfilled = settled.filter(
    (result): result is PromiseFulfilledResult<SearchHit[]> => result.status === 'fulfilled',
  );
  if (fulfilled.length === 0) {
    const first = settled[0];
    throw first && first.status === 'rejected' ? first.reason : new Error('Detail search failed.');
  }
  for (const result of settled) {
    if (result.status === 'rejected') {
      logger?.warn?.(
        `Detail search query failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
      );
    }
  }
  return mergeHits(fulfilled.flatMap((result) => result.value));
}

export interface DetailOptions {
  refresh?: boolean;
  /** Aborted when the student leaves the page: stops searches, fetches and AI calls. */
  signal?: AbortSignal;
}

/** The error an aborted caller should see (its own reason when it has one). */
function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Aborted');
}

/**
 * Bare hostnames for `allowedDomains` and the official-source check: ROR records
 * mix bare domains ("tum.de") with full URLs ("https://www.tum.de/"), and the
 * search API only understands hostnames.
 */
export function officialDomains(record: {
  domains?: string[] | null;
  website?: string | null;
}): string[] {
  const hosts = new Set<string>();
  for (const value of [...(record.domains ?? []), record.website ?? null]) {
    if (!value) continue;
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) continue;
    const host = hostOf(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    if (!host) continue;
    // A `www.` entry is the same site as its bare host: keep one, the bare one.
    hosts.add(host.replace(/^www\./, ''));
  }
  return [...hosts];
}

/**
 * OpenRouter provides verified web search. If it is not configured but an
 * OpenCode key is, detail still works by fetching the university's own pages
 * and extracting facts from that same text (the quote check never relaxes).
 */
async function detailProvider(deps: CoreDeps): Promise<'openrouter' | 'opencode'> {
  const provider = await pickFinderProvider(deps);
  if (provider) return provider;
  throw new Error(
    'University detail needs an OpenRouter key (verified web search) or an OpenCode key (direct official-page fetch).',
  );
}

/**
 * Design §7.3 detail page: focused searches aimed at the university's own
 * domain, full text of the best official pages, the same quote check, and a
 * 30-day cache (1 day when fewer than 3 facts were found).
 */
export async function loadDetail(
  deps: CoreDeps,
  ror: RorStore,
  rorId: string,
  program: string,
  options: DetailOptions = {},
): Promise<UniDetail> {
  const signal = options.signal;
  if (signal?.aborted) throw abortError(signal);
  const now = deps.now?.() ?? new Date();
  const checkedAt = now.toISOString();
  const record = await ror.byRorId(rorId);
  if (!record) {
    throw new Error(
      `Unknown ROR id: ${rorId}. Only active education organizations are ` +
        'in the bundled registry (data/registry.sqlite); use an ID from Finder results.',
    );
  }

  if (!options.refresh && deps.details) {
    const cached = await deps.details.get(record.ror_id, program);
    if (cached) {
      const ttl =
        foundFactCount(cached.detail) < DETAIL_SPARSE_MIN_FACTS
          ? DETAIL_SPARSE_CACHE_TTL_MS
          : DETAIL_CACHE_TTL_MS;
      if (isFresh(cached.checkedAt, now, ttl)) {
        // A deadline that has passed since the cache was written is no longer shown as next.
        const stale = cached.detail.nextDeadline.value;
        if (stale !== null && !nextDeadlineIsUpcoming(stale, now)) {
          if (!Number.isFinite(Date.parse(stale))) {
            deps.logger?.warn?.(`Unparseable deadline: ${stale}`);
          }
          return { ...cached.detail, nextDeadline: emptyFact<string>(cached.checkedAt) };
        }
        return cached.detail;
      }
    }
  }

  if (signal?.aborted) throw abortError(signal);
  const provider = await detailProvider(deps);
  if (signal?.aborted) throw abortError(signal);
  const client = await createAiClient(provider, deps, { signal });
  // Budget: every provider call (search or chat) counts against DETAIL_MAX_AI_CALLS.
  let aiCalls = 0;
  const budgeted: AiClient = {
    ...client,
    search: (query, opts) => {
      aiCalls++;
      return client.search(query, opts);
    },
    chat: (messages, opts) => {
      aiCalls++;
      return client.chat(messages, opts);
    },
  };
  const keywords = programKeywords(program);

  let hits: SearchHit[] = [];
  if (provider === 'openrouter') {
    // Bare hostnames only: the record mixes domains with a full website URL.
    const allowedDomains = officialDomains(record);
    const queries = detailQueries(record.name, program);
    hits = await searchAll(
      budgeted,
      queries,
      { allowedDomains, maxResults: DETAIL_SEARCH_MAX_RESULTS, signal },
      deps.logger,
    );
    if (hits.length === 0 && aiCalls < DETAIL_MAX_AI_CALLS) {
      hits = await searchAll(
        budgeted,
        queries,
        { maxResults: DETAIL_SEARCH_MAX_RESULTS, signal },
        deps.logger,
      );
    }
    if (signal?.aborted) throw abortError(signal);
    hits = await enrichHitsWithPages(deps.http, record, hits, {
      maxCharsPerHit: DETAIL_MAX_CHARS_PER_HIT,
      maxPages: DETAIL_ENRICH_PAGES,
      keywords,
      pageCache: deps.pages,
      timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      deadline: Date.now() + DETAIL_ENRICH_TIMEOUT_MS,
      signal,
      logger: deps.logger,
    });
  } else {
    deps.logger?.info?.(
      `OpenRouter key not set; fetching ${record.name}'s official pages for OpenCode extraction.`,
    );
    const pages = await fetchUniversityPages(deps.http, record, program, deps.logger, undefined, {
      pageCache: deps.pages,
      timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      deadline: Date.now() + 60_000,
      keywords,
      signal,
    });
    hits = pages.map((hit) => ({
      ...hit,
      text: focusText(hit.text, DETAIL_MAX_CHARS_PER_HIT, keywords),
    }));
  }

  if (signal?.aborted) throw abortError(signal);
  if (hits.length === 0) {
    deps.logger?.warn?.(`No detail sources for ${record.name}`);
    return emptyDetail(record.ror_id, program, checkedAt);
  }

  // The prompt and the quote check see exactly the same text.
  hits = fitBudget(hits, DETAIL_MAX_CHARS_PER_HIT, DETAIL_MAX_TOTAL_CHARS);

  let parsed: UniDetailAi;
  try {
    parsed = await callJson({
      schema: uniDetailAiSchema,
      messages: detailPrompt(
        record.name,
        program,
        hits,
        DETAIL_MAX_CHARS_PER_HIT,
        DETAIL_MAX_TOTAL_CHARS,
      ),
      complete: (messages, attempt) =>
        budgeted.chat(messages, {
          json: true,
          temperature: 0.1,
          maxTokens: nextTokenBudget(DETAIL_MAX_TOKENS, attempt),
          signal,
        }),
      logger: deps.logger,
    });
  } catch (error) {
    // A malformed AI reply must not turn the page into "could not load"; a real
    // provider/network error still surfaces.
    if (!(error instanceof AiFormatError)) throw error;
    deps.logger?.error?.(
      `Detail extraction failed for ${record.name}: ${error.message}`,
    );
    return emptyDetail(record.ror_id, program, checkedAt);
  }

  const index = CitationIndex.fromHits(hits);
  const domains = officialDomains(record);
  const optionsFor = (kind: FactKind, extra: { minTokenSupport?: number } = {}) => ({
    kind,
    officialDomains: domains,
    checkedAt,
    ...extra,
  });
  // Scholarships and requirements are high-stakes: a loose word-overlap match
  // is not evidence, so their token threshold is 0.7 instead of the default.
  const STRICT_TEXT = { minTokenSupport: 0.7 };

  const nextDeadlineRaw = validateStringFact(parsed.nextDeadline, index, optionsFor('date'));
  const nextDeadline =
    nextDeadlineRaw.value !== null && !nextDeadlineIsUpcoming(nextDeadlineRaw.value, now)
      ? emptyFact<string>(checkedAt)
      : nextDeadlineRaw;
  if (
    nextDeadline.value === null &&
    nextDeadlineRaw.value !== null &&
    !Number.isFinite(Date.parse(nextDeadlineRaw.value))
  ) {
    deps.logger?.warn?.(`Unparseable deadline: ${nextDeadlineRaw.value}`);
  }

  const detail: UniDetail = {
    rorId: record.ror_id,
    program,
    overview: validateStringFact(parsed.overview, index, optionsFor('text')),
    languages: validateStringArrayFact(parsed.languages, index, optionsFor('languages')),
    tuition: validateStringFact(parsed.tuition, index, optionsFor('tuition')),
    scholarships: validateStringFact(parsed.scholarships, index, optionsFor('text', STRICT_TEXT)),
    deadlines: validateStringFact(parsed.deadlines, index, optionsFor('date')),
    nextDeadline,
    exams: validateStringArrayFact(parsed.exams, index, optionsFor('exams')),
    requirements: validateStringFact(parsed.requirements, index, optionsFor('text', STRICT_TEXT)),
    applyUrl: validateStringFact(parsed.applyUrl, index, optionsFor('url')),
    checkedAt,
  };

  if (foundFactCount(detail) < DETAIL_SPARSE_MIN_FACTS) {
    deps.logger?.info?.(
      `Detail for ${record.name} found ${foundFactCount(detail)} fact(s); cached for a day only.`,
    );
  }
  // A load cancelled while the model was replying is not worth caching: the
  // student left, and a half-finished run must not become the next 30-day answer.
  if (signal?.aborted) throw abortError(signal);
  if (deps.details) await deps.details.put(detail);
  return detail;
}

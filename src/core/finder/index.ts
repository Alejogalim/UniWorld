import type {
  FinderEvent,
  Profile,
  Provider,
  RemovalReason,
  RemovalReasons,
  SearchInput,
  UniDetail,
  UniResult,
} from '../contracts';
import { createAiClient, FINDER_NEEDS_OPENROUTER, pickFinderProvider, resolveModel } from '../ai/index';
import type { AiClient } from '../ai/types';
import {
  DEFAULT_MODEL,
  MAX_RESULTS,
  MIN_VERIFIED_RESULTS,
  SEARCH_CACHE_TTL_MS,
  SEARCH_MAX_RESULTS_PER_QUERY,
} from '../config';
import { CitationIndex } from '../grounding/citationValidator';
import type { RorStore } from '../grounding/rorStore';
import type { CoreDeps } from '../ports';
import { loadDetail, type DetailOptions } from './detail';
import { extractCandidates } from './extract';
import { planQueries } from './planQueries';
import { deterministicResults, rankVerified } from './rank';
import { pageCandidates, type CandidateGroup, type PageCandidatesResult } from './suggest';
import { mergeResults, verifyCandidates, type VerifiedUniversity } from './verify';

export interface FinderContext {
  deps: CoreDeps;
  ror: RorStore;
}

export interface FinderApi {
  search(
    input: SearchInput,
    onEvent: (event: FinderEvent) => void,
    opts?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<void>;
  detail(rorId: string, program: string, options?: DetailOptions): Promise<UniDetail>;
}

const TOO_FEW = "Couldn't verify enough results, try a narrower scope.";

/** True when a cached search is still inside the freshness window (Design §14 parity with detail). */
function cacheIsFresh(createdAt: string, now: Date): boolean {
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && now.getTime() - created < SEARCH_CACHE_TTL_MS;
}

type EmitFn = (event: FinderEvent) => void;

interface WebResult extends PageCandidatesResult {
  candidates: Awaited<ReturnType<typeof extractCandidates>>;
  index: CitationIndex;
}

/** OpenRouter path: planned web search, then extraction from the hits. */
async function webCandidates(
  client: AiClient,
  profile: Profile,
  input: SearchInput,
  deps: CoreDeps,
  onEvent: EmitFn,
  signal?: AbortSignal,
): Promise<WebResult> {
  onEvent({ type: 'progress', message: 'Searching the web…' });
  signal?.throwIfAborted();
  const queries = await planQueries(client, profile, input, deps.logger, signal);
  const hits = await client.search(queries, { maxResults: SEARCH_MAX_RESULTS_PER_QUERY, signal });
  if (hits.length === 0) {
    return { candidates: [], index: CitationIndex.fromHits([]), removed: 0, reasons: {} };
  }
  try {
    let candidates = await extractCandidates(client, profile, input.careers, hits, deps.logger, signal);
    if (candidates.length === 0) {
      // The AI answered but found nothing in otherwise non-empty hits: one retry.
      onEvent({ type: 'progress', message: 'No candidates found in the search results — retrying once.' });
      candidates = await extractCandidates(client, profile, input.careers, hits, deps.logger, signal);
      if (candidates.length === 0) {
        return {
          candidates: [],
          index: CitationIndex.fromHits(hits),
          removed: 1,
          reasons: { ai_answer_rejected: 1 },
        };
      }
    }
    return { candidates, index: CitationIndex.fromHits(hits), removed: 0, reasons: {} };
  } catch (error) {
    deps.logger?.error?.(
      `Web extraction failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      candidates: [],
      index: CitationIndex.fromHits(hits),
      removed: 1,
      reasons: { ai_answer_rejected: 1 },
    };
  }
}

function addReason(reasons: RemovalReasons, reason: RemovalReason, count = 1): void {
  reasons[reason] = (reasons[reason] ?? 0) + count;
}

function mergeReasons(into: RemovalReasons, from: RemovalReasons | undefined): void {
  if (!from) return;
  for (const [reason, count] of Object.entries(from) as [RemovalReason, number][]) {
    addReason(into, reason, count);
  }
}

export async function finderSearch(
  ctx: FinderContext,
  input: SearchInput,
  onEvent: (event: FinderEvent) => void,
  opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<void> {
  const { deps, ror } = ctx;
  const now = deps.now?.() ?? new Date();
  const checkedAt = now.toISOString();
  const signal = opts?.signal;
  // Read by the abort catch below: how far the run got and what to report.
  let provider: Provider | null = null;
  let aiCalls = 0;
  let verifiedCount = 0;
  let totalRemoved = 0;

  try {
    const profile = await deps.profile.get();
    if (!profile) {
      onEvent({ type: 'error', message: 'Complete onboarding before searching.' });
      return;
    }

    provider = await pickFinderProvider(deps);
    if (!provider) {
      onEvent({ type: 'error', message: FINDER_NEEDS_OPENROUTER });
      return;
    }

    if (deps.searches && !opts?.refresh) {
      const cached = await deps.searches.get(input);
      // Design promise: deadlines, tuition and programmes change every cycle — a
      // search older than SEARCH_CACHE_TTL_MS must not be served as current.
      if (cached && cacheIsFresh(cached.createdAt, now)) {
        onEvent({ type: 'progress', message: 'Loaded cached results.' });
        const seen = new Set<string>();
        const results = cached.results.filter((result) => {
          if (seen.has(result.rorId)) return false;
          seen.add(result.rorId);
          return true;
        });
        for (const result of results) onEvent({ type: 'result', uni: result });
        onEvent({
          type: 'done',
          verified: results.length,
          removed: cached.rejectedCount,
          usage: { model: await resolveModel(deps, provider), aiCalls: 0 },
        });
        return;
      }
    }

    // Count every AI call the search makes (contract: done.usage.aiCalls) — the
    // wrapper forwards everything else untouched.
    const inner = await createAiClient(provider, deps, { signal });
    const client: AiClient = {
      ...inner,
      chat: (messages, options) => {
        aiCalls++;
        return inner.chat(messages, options);
      },
      search: (queries, options) => {
        aiCalls++;
        return inner.search(queries, options);
      },
    };

    const reasons: RemovalReasons = {};
    const verifiedAll: VerifiedUniversity[] = [];

    const emitDeterministic = (verified: VerifiedUniversity[]) => {
      if (verified.length === 0) return;
      for (const entry of deterministicResults(verified, profile, input)) {
        onEvent({ type: 'result', uni: entry.result });
      }
    };

    const verifyGroup = async (group: CandidateGroup) => {
      const { verified, removed, reasons: groupReasons } = await verifyCandidates(group.candidates, {
        ror,
        index: CitationIndex.fromHits(group.hits),
        profile,
        input,
        checkedAt,
      });
      totalRemoved += removed;
      mergeReasons(reasons, groupReasons);
      verifiedAll.push(...verified);
      emitDeterministic(verified);
    };

    if (provider === 'openrouter') {
      const found = await webCandidates(client, profile, input, deps, onEvent, signal);
      totalRemoved += found.removed;
      mergeReasons(reasons, found.reasons);

      if (found.candidates.length > 0) {
        onEvent({
          type: 'progress',
          message: `Checking ${found.candidates.length} candidates against the university registry…`,
        });
        const { verified, removed, reasons: verifyReasons } = await verifyCandidates(found.candidates, {
          ror,
          index: found.index,
          profile,
          input,
          checkedAt,
        });
        totalRemoved += removed;
        mergeReasons(reasons, verifyReasons);
        verifiedAll.push(...verified);
        onEvent({
          type: 'progress',
          message: `${verified.length} verified, ${removed} removed.`,
        });
      }
    } else {
      const pageResult = await pageCandidates(
        deps.http,
        client,
        profile,
        input,
        ror,
        deps.logger,
        (message) => onEvent({ type: 'progress', message }),
        verifyGroup,
        { pageCache: deps.pages },
        signal,
      );
      totalRemoved += pageResult.removed;
      mergeReasons(reasons, pageResult.reasons);
    }

    // Different groups can ground to the same ROR id (shared domains); keep one.
    const byRorId = new Map<string, VerifiedUniversity>();
    for (const entry of verifiedAll) {
      const existing = byRorId.get(entry.result.rorId);
      if (!existing) {
        byRorId.set(entry.result.rorId, entry);
      } else {
        byRorId.set(entry.result.rorId, {
          ...existing,
          result: mergeResults(existing.result, entry.result),
        });
      }
    }
    const uniqueVerified = [...byRorId.values()];

    if (uniqueVerified.length === 0) {
      onEvent({ type: 'progress', message: TOO_FEW });
      onEvent({
        type: 'done',
        verified: 0,
        removed: totalRemoved,
        ...(Object.keys(reasons).length > 0 ? { reasons } : {}),
        usage: { model: await resolveModel(deps, provider), aiCalls },
      });
      return;
    }

    const ranked = await rankVerified(client, profile, input, uniqueVerified, deps.logger, signal);
    const results = ranked.slice(0, MAX_RESULTS).map((entry) => entry.result);
    const capped = Math.max(0, ranked.length - results.length);
    if (capped > 0) {
      totalRemoved += capped;
      addReason(reasons, 'over_cap', capped);
    }

    // Re-emit better-ranked versions: the UI replaces rows by rorId and re-sorts.
    for (const result of results) onEvent({ type: 'result', uni: result as UniResult });

    if (results.length < MIN_VERIFIED_RESULTS) {
      onEvent({ type: 'progress', message: TOO_FEW });
    }

    if (deps.searches && results.length > 0) {
      await deps.searches.put(input, {
        results,
        rejectedCount: totalRemoved,
        createdAt: checkedAt,
      });
    }

    verifiedCount = results.length;
    onEvent({
      type: 'done',
      verified: results.length,
      removed: totalRemoved,
      ...(Object.keys(reasons).length > 0 ? { reasons } : {}),
      usage: { model: await resolveModel(deps, provider), aiCalls },
    });
  } catch (error) {
    // A stopped search is not an error: the UI keeps the partial results on
    // screen (useFinder treats an abort as a normal end of run).
    if (signal?.aborted) {
      deps.logger?.debug?.('Finder search stopped by the student.');
      onEvent({
        type: 'done',
        verified: verifiedCount,
        removed: totalRemoved,
        usage: {
          model: provider ? await resolveModel(deps, provider) : DEFAULT_MODEL,
          aiCalls,
        },
      });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    deps.logger?.error?.(`Finder search failed: ${message}`);
    onEvent({ type: 'error', message });
  }
}

export function createFinder(ctx: FinderContext): FinderApi {
  return {
    search: (input, onEvent, opts) => finderSearch(ctx, input, onEvent, opts),
    detail: (rorId, program, options) => loadDetail(ctx.deps, ctx.ror, rorId, program, options),
  };
}

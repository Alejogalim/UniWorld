/**
 * The `rank` AI job (plan W3.A, W8). The deterministic order is already on screen; the model may
 * only move rows and write the one-line explanation, never add a row or a fact.
 *
 * The top rows go out as parallel calls of `RANK_CHUNK_ROWS` each: a reply of ten items is short
 * enough to land in about two seconds, and one call's slow first token no longer holds the other
 * call's items back. Every `{id, career, whyFits}` item that closes is applied and emitted at once,
 * so the list reorders while the calls are still writing. Items from all calls merge into one
 * adjustments map and `sortRanked` fixes the final order, so arrival order never changes it. A
 * cut-off or failed call keeps the items that fully arrived; a missing key leaves the deterministic
 * order in place with templated explanations — no error.
 */
import type { AiClient } from '../ai/types';
import type { Profile, ProgrammeRow, RankedProgramme } from '../contracts';
import { createJobClient } from '../ai/index';
import { jsonSchemaFor } from '../ai/json';
import { JsonArrayStream } from '../ai/jsonStream';
import { programmeRankPrompt } from '../ai/prompts';
import { RANK_MAX_TOKENS } from '../config';
import type { TokenUsage } from '../ai/types';
import type { CoreDeps, Logger } from '../ports';
import { programmeKey } from '../sources/routing';
import { programmeRankItemSchema, programmeRankWireSchema } from '../schemas';
import { overallOf, sanitizeWhyFits, templateWhyFits } from './score';

export interface RankOptions {
  deps: CoreDeps;
  profile: Profile;
  careers: string[];
  fieldOfStudy: string[];
  signal?: AbortSignal;
  logger?: Logger;
  onUsage?: (usage: TokenUsage) => void;
  /** Fires after every item that lands, with the whole list in its current order. */
  onUpdate?: (rows: RankedProgramme[]) => void;
  /** Test seam: the resolved job client, so no provider is created. */
  client?: AiClient;
  /**
   * The list on screen right now. Sources may still be streaming while the ranking runs, so
   * progressive updates read from here instead of the snapshot the call started with.
   */
  liveRows?: () => RankedProgramme[];
}

export interface RankAdjustment {
  career: number;
  whyFits: string;
}

export interface RankResult {
  rows: RankedProgramme[];
  aiCalls: number;
  /** Keyed by programme key, so a national row that replaced the portal row keeps its rank. */
  adjustments: Map<string, RankAdjustment>;
}

export const RANK_TOP_ROWS = 20;
/** One model call ranks this many rows; the top rows are split across parallel calls. */
export const RANK_CHUNK_ROWS = 10;

function rowId(row: ProgrammeRow): string {
  return `${row.source}:${row.sourceKey}`;
}

function payload(rows: RankedProgramme[]) {
  return rows.map((entry) => ({
    id: rowId(entry.row),
    title: entry.row.title,
    university: entry.row.university.name,
    country: entry.row.countryCode,
    fields: entry.row.fields,
    languages: entry.row.languages ?? [],
    tuition: entry.row.tuition
      ? { amount: entry.row.tuition.amount, currency: entry.row.tuition.currency, period: entry.row.tuition.period }
      : null,
    freeForStudent: entry.free,
    feeStatus: entry.feeStatus,
    careerScore: Math.round(entry.fit.career * 100) / 100,
  }));
}

function applyItem(
  entry: RankedProgramme,
  item: { career: number; whyFits: string },
  profile: Profile,
): RankedProgramme {
  const career = Math.max(0, Math.min(1, item.career));
  const fit = { ...entry.fit, career };
  fit.overall = overallOf(fit, entry.free);
  const why = sanitizeWhyFits(item.whyFits, profile, entry.row, entry.free);
  return {
    ...entry,
    whyFits: why ?? templateWhyFits(profile, entry.row, entry.free),
    fit,
  };
}

function sortRanked(rows: RankedProgramme[]): RankedProgramme[] {
  return [...rows].sort((a, b) => {
    if (b.fit.overall !== a.fit.overall) return b.fit.overall - a.fit.overall;
    if (a.free !== b.free) {
      const rank = (free: boolean | null) => (free === true ? 0 : free === null ? 1 : 2);
      return rank(a.free) - rank(b.free);
    }
    return a.row.title.localeCompare(b.row.title);
  });
}

function uiLanguage(profile: Profile): string {
  return profile.uiLang === 'es' ? 'Spanish' : profile.uiLang === 'vi' ? 'Vietnamese' : 'English';
}

function withAdjustment(
  entry: RankedProgramme,
  adjustment: RankAdjustment | undefined,
  profile: Profile,
): RankedProgramme {
  if (!adjustment) return entry;
  return applyItem(entry, adjustment, profile);
}

/** Applies streamed adjustments to any row set (the final list may have grown while ranking ran). */
export function applyAdjustments(
  rows: RankedProgramme[],
  adjustments: Map<string, RankAdjustment>,
  profile: Profile,
): RankedProgramme[] {
  return sortRanked(rows.map((entry) => withAdjustment(entry, adjustments.get(programmeKey(entry.row)), profile)));
}

/**
 * Ranks the deterministic top rows with the model, streaming each explanation as it closes.
 * Returns the same rows in a possibly different order; `aiCalls` is 1 only when a model call was
 * actually made. `adjustments` are keyed by programme, so they survive a source merge.
 */
export async function aiRank(rows: RankedProgramme[], options: RankOptions): Promise<RankResult> {
  if (rows.length === 0) return { rows, aiCalls: 0, adjustments: new Map() };

  const top = sortRanked(rows).slice(0, RANK_TOP_ROWS);
  const byId = new Map(top.map((entry) => [rowId(entry.row), entry]));
  const adjustments = new Map<string, RankAdjustment>();
  const ordered = (list: RankedProgramme[]) =>
    sortRanked(list.map((entry) => withAdjustment(entry, adjustments.get(programmeKey(entry.row)), options.profile)));
  const onScreen = () => ordered(options.liveRows?.() ?? rows);
  const accept = (raw: unknown) => {
    const parsed = programmeRankItemSchema.safeParse(raw);
    if (!parsed.success) return;
    const entry = byId.get(parsed.data.id);
    if (!entry) return; // ids the model was not given are ignored
    const key = programmeKey(entry.row);
    if (adjustments.has(key)) return;
    adjustments.set(key, { career: parsed.data.career, whyFits: parsed.data.whyFits });
    options.onUpdate?.(onScreen());
  };

  const language = uiLanguage(options.profile);
  const wire = jsonSchemaFor(programmeRankWireSchema, 'programme_rank') ?? undefined;
  const chunks: RankedProgramme[][] = [];
  for (let start = 0; start < top.length; start += RANK_CHUNK_ROWS) {
    chunks.push(top.slice(start, start + RANK_CHUNK_ROWS));
  }

  let client: AiClient;
  try {
    client = options.client ?? (await createJobClient(options.deps, 'rank', null, undefined, options.signal)).client;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    options.logger?.warn?.(
      `Ranking call failed, keeping what arrived: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { rows: onScreen(), aiCalls: 0, adjustments };
  }

  let aiCalls = 0;
  await Promise.all(
    chunks.map(async (chunk) => {
      aiCalls += 1;
      const stream = new JsonArrayStream('items');
      let tokens = 0;
      try {
        // A ten-line reply plus JSON scaffolding; headroom so a verbose line cannot truncate it.
        const reply = await client.stream(programmeRankPrompt(options.profile, payload(chunk), language), {
          json: true,
          jsonSchema: wire,
          temperature: 0.2,
          maxTokens: Math.min(8000, RANK_MAX_TOKENS + chunk.length * 100),
          reasoning: 'off',
          signal: options.signal,
          onUsage: options.onUsage,
          onToken: (token) => {
            tokens += 1;
            for (const object of stream.push(token)) accept(object);
          },
        });
        for (const object of stream.finish()) accept(object);
        // A provider that ignores onToken streams nothing: scan the complete reply once.
        if (tokens === 0) {
          const whole = new JsonArrayStream('items');
          for (const object of whole.push(reply)) accept(object);
        }
      } catch (error) {
        if (options.signal?.aborted) throw error;
        // This call keeps the items that already landed; the other calls carry on.
        options.logger?.warn?.(
          `Ranking call failed, keeping what arrived: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }),
  );

  // Sources may have added rows since the call: the caller applies these to its final list too.
  return { rows: onScreen(), aiCalls, adjustments };
}

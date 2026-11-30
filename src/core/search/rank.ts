/**
 * The one `rank` AI call (plan W3.A). The deterministic order is already on screen; the model may
 * only move rows and write the one-line explanation, never add a row or a fact. A failed or
 * missing key leaves the deterministic order in place with templated explanations — no error.
 */
import type { Profile, ProgrammeRow, RankedProgramme } from '../contracts';
import { createJobClient } from '../ai/index';
import { callJson } from '../ai/json';
import { programmeRankPrompt } from '../ai/prompts';
import { RANK_MAX_TOKENS } from '../config';
import type { TokenUsage } from '../ai/types';
import type { CoreDeps, Logger } from '../ports';
import { jsonSchemaFor } from '../ai/json';
import { programmeRankSchema, programmeRankWireSchema } from '../schemas';
import { overallOf, sanitizeWhyFits, templateWhyFits } from './score';

export interface RankOptions {
  deps: CoreDeps;
  profile: Profile;
  careers: string[];
  fieldOfStudy: string[];
  signal?: AbortSignal;
  logger?: Logger;
  onUsage?: (usage: TokenUsage) => void;
}

export const RANK_TOP_ROWS = 60;

export function rowId(row: ProgrammeRow): string {
  return `${row.source}:${row.sourceKey}`;
}

function payload(rows: RankedProgramme[]) {
  return rows.map((entry) => ({
    id: rowId(entry.row),
    title: entry.row.title,
    university: entry.row.university.name,
    country: entry.row.countryCode,
    city: entry.row.city ?? null,
    fields: entry.row.fields,
    languages: entry.row.languages ?? [],
    durationMonths: entry.row.durationMonths ?? null,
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
  item: { career: number; whyFits: string } | undefined,
  profile: Profile,
): RankedProgramme {
  if (!item) return entry;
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

export function sortRanked(rows: RankedProgramme[]): RankedProgramme[] {
  return [...rows].sort((a, b) => {
    if (b.fit.overall !== a.fit.overall) return b.fit.overall - a.fit.overall;
    if (a.free !== b.free) {
      const rank = (free: boolean | null) => (free === true ? 0 : free === null ? 1 : 2);
      return rank(a.free) - rank(b.free);
    }
    return a.row.title.localeCompare(b.row.title);
  });
}

/**
 * Ranks the deterministic top rows with the model. Returns the same rows in a possibly different
 * order; `aiCalls` is 1 only when a model call was actually made.
 */
export async function aiRank(
  rows: RankedProgramme[],
  options: RankOptions,
): Promise<{ rows: RankedProgramme[]; aiCalls: number }> {
  if (rows.length === 0) return { rows, aiCalls: 0 };

  const top = sortRanked(rows).slice(0, RANK_TOP_ROWS);
  // One explanation line per row plus the JSON scaffolding runs past RANK_MAX_TOKENS at 60 rows,
  // and a cut reply loses every explanation (there is exactly one call, so no retry can fix it).
  const replyBudget = Math.min(8000, RANK_MAX_TOKENS + top.length * 80);
  let aiCalls = 0;
  let items: Array<{ id: string; career: number; whyFits: string }> = [];
  try {
    const { client } = await createJobClient(options.deps, 'rank', null, undefined, options.signal);
    aiCalls = 1;
    const language = options.profile.uiLang === 'es' ? 'Spanish' : options.profile.uiLang === 'vi' ? 'Vietnamese' : 'English';
    const parsed = await callJson({
      schema: programmeRankSchema,
      messages: programmeRankPrompt(options.profile, payload(top), language),
      // Exactly one provider call per search: a format failure keeps the deterministic order
      // instead of paying for a retry the student never asked for.
      retries: 0,
      complete: (messages, attempt) =>
        client.chat(messages, {
          json: true,
          jsonSchema: jsonSchemaFor(programmeRankWireSchema, 'programme_rank') ?? undefined,
          temperature: 0.2,
          maxTokens: replyBudget * 2 ** attempt,
          reasoning: 'off',
          signal: options.signal,
          onUsage: options.onUsage,
        }),
      logger: options.logger,
    });
    items = parsed.items;
  } catch (error) {
    options.logger?.warn?.(
      `Ranking call failed, keeping the deterministic order: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { rows: sortRanked(rows), aiCalls };
  }

  const byId = new Map(top.map((entry) => [rowId(entry.row), entry]));
  const given = new Set<string>();
  const adjusted = new Map<string, RankedProgramme>();
  for (const item of items) {
    const entry = byId.get(item.id);
    if (!entry || given.has(item.id)) continue; // ids the model was not given are ignored
    given.add(item.id);
    adjusted.set(item.id, applyItem(entry, item, options.profile));
  }

  const merged = rows.map((entry) => adjusted.get(rowId(entry.row)) ?? entry);
  return { rows: sortRanked(merged), aiCalls };
}

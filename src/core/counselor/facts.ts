import type { CounselorArea, CounselorFacts } from '../contracts';
import { stripReplyTags, visibleReply } from './replyTag';

/**
 * The counselor's hidden checklist (plan 43). The model leads the conversation
 * across all of them; the student never sees the list. The profile stores what
 * was learned, so it survives new conversations and feeds the career ideas.
 */
export const COUNSELOR_AREAS = [
  'interests',
  'strengths',
  'values',
  'workStyle',
  'limits',
  'timeline',
  'familyPressure',
  'afterSchool',
] as const satisfies readonly CounselorArea[];

export type AreaFacts = Record<CounselorArea, string[]>;

/**
 * The five areas career ideas actually need (plan 43, W2.C review). Timeline,
 * family pressure and plans after school are still asked about and recorded,
 * but they never block the career ideas.
 */
export const REQUIRED_AREAS = ['interests', 'strengths', 'values', 'workStyle', 'limits'] as const;
export type RequiredArea = (typeof REQUIRED_AREAS)[number];

/** Internal labels for the hidden context message. Never shown to the student. */
export const AREA_LABELS: Record<CounselorArea, string> = {
  interests: 'Interests',
  strengths: 'Strengths and grades',
  values: 'Values',
  workStyle: 'Work style',
  limits: 'Practical limits (budget, countries, distance, languages)',
  timeline: 'Timeline',
  familyPressure: 'Family pressure',
  afterSchool: 'Plans after school',
};

/** At most this many phrases per area, so a long chat cannot bloat the prompt. */
const MAX_ITEMS = 5;
const MAX_ITEM_CHARS = 120;
/**
 * A phrase is shown as a chip and read as text, never as markup: a student who
 * types "</facts>" must not carry the tag into the stored JSON (and so into
 * the block's own delimiter). Comparisons like "grades < 80" keep their sign.
 */
const TAG_LIKE = /<\/?[a-z][^>]*>/gi;

export function emptyAreaFacts(): AreaFacts {
  return {
    interests: [],
    strengths: [],
    values: [],
    workStyle: [],
    limits: [],
    timeline: [],
    familyPressure: [],
    afterSchool: [],
  };
}

export function isCounselorArea(value: unknown): value is CounselorArea {
  return typeof value === 'string' && (COUNSELOR_AREAS as readonly string[]).includes(value);
}

/** Trims, drops empty phrases, caps length and count. Never throws. */
export function cleanItems(value: unknown): string[] {
  if (typeof value === 'string') value = [value];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const clean = item.replace(TAG_LIKE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM_CHARS);
    if (!clean) continue;
    if (out.some((existing) => existing.toLowerCase() === clean.toLowerCase())) continue;
    out.push(clean);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** The facts as an area → phrases record, missing areas empty. */
export function readAreaFacts(raw: unknown): AreaFacts {
  const facts = emptyAreaFacts();
  if (!raw || typeof raw !== 'object') return facts;
  for (const area of COUNSELOR_AREAS) {
    facts[area] = cleanItems((raw as Record<string, unknown>)[area]);
  }
  return facts;
}

/** Code-side merge: areas the model reported replace their list; the rest keep what they had. */
export function mergeAreaFacts(previous: AreaFacts, incoming: Partial<AreaFacts>): AreaFacts {
  const merged = { ...previous };
  for (const area of COUNSELOR_AREAS) {
    const items = incoming[area];
    if (items !== undefined) merged[area] = cleanItems(items);
  }
  return merged;
}

/** Areas with at least one concrete phrase. An explicit "no idea yet" the student said counts. */
export function coveredAreas(facts: AreaFacts): CounselorArea[] {
  return COUNSELOR_AREAS.filter((area) => facts[area].length > 0);
}

/** The required areas with nothing concrete yet, in checklist order: these block the career ideas. */
export function missingAreas(facts: AreaFacts): CounselorArea[] {
  return REQUIRED_AREAS.filter((area) => facts[area].length === 0);
}

/** Every area with nothing concrete yet, required or not: still worth asking about. */
export function openAreas(facts: AreaFacts): CounselorArea[] {
  return COUNSELOR_AREAS.filter((area) => facts[area].length === 0);
}

/** Career ideas unlock when the five required areas have something concrete (plan 43, W2.C review). */
export function coverageComplete(facts: AreaFacts): boolean {
  return missingAreas(facts).length === 0;
}

/** The stored profile shape: facts + the areas they cover + when they were last written. */
export function toCounselorFacts(facts: AreaFacts, now: Date = new Date()): CounselorFacts {
  return {
    facts,
    covered: coveredAreas(facts),
    updatedAt: now.toISOString(),
  };
}

export function factsFromProfile(counselorFacts: CounselorFacts | undefined | null): AreaFacts {
  return readAreaFacts(counselorFacts?.facts ?? null);
}

/** Plain lines for the hidden context message. English labels, student's own phrases. */
export function factsToText(facts: AreaFacts): string {
  return COUNSELOR_AREAS.map((area) => {
    const items = facts[area];
    return `${AREA_LABELS[area]}: ${items.length ? items.join('; ') : '(nothing yet)'}`;
  }).join('\n');
}

// ---------- The hidden structured block ----------

const FACTS_OPEN = /<\s*facts\s*>/i;
const FACTS_CLOSE = /<\s*\/\s*facts\s*>/i;
const FACTS_CLOSE_ALL = /<\s*\/\s*facts\s*>/gi;
const FACTS_BLOCK = /<\s*facts\s*>([\s\S]*?)<\s*\/\s*facts\s*>/gi;

export interface ParsedFacts {
  facts: AreaFacts;
  /** Areas the model actually reported (absent areas keep their previous list). */
  reported: Partial<AreaFacts>;
  /** Areas the reply's question was about, as the model reported them. */
  asked: CounselorArea[];
  /** The block's JSON was usable. False means: keep the previous facts untouched. */
  ok: boolean;
}

function parseJsonLoose(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const text = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(text);
  } catch {
    // Some models trail a comma or a stray sentence; take the outermost object.
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Where the hidden block starts in a raw reply, or -1. By protocol it is the very last thing. */
function blockStart(raw: string): number {
  return raw.search(FACTS_OPEN);
}

/**
 * The block's JSON, or null. Everything after the first `<facts>` is protocol,
 * so a phrase that itself holds "</facts>" (a student said the tag, the model
 * copied it) cannot cut the block short: the last closing tag that yields JSON
 * wins, and an unterminated block is read up to the end of the reply.
 */
function readBlockPayload(raw: string): unknown {
  const start = blockStart(raw);
  if (start < 0) return null;
  const open = FACTS_OPEN.exec(raw.slice(start));
  if (!open) return null;
  const body = raw.slice(start + open.index + open[0].length);
  const closes = [...body.matchAll(FACTS_CLOSE_ALL)];
  if (closes.length === 0) return parseJsonLoose(body);
  for (let index = closes.length - 1; index >= 0; index--) {
    const payload = parseJsonLoose(body.slice(0, closes[index]!.index));
    if (payload && typeof payload === 'object') return payload;
  }
  return null;
}

/**
 * Reads the `<facts>{json}</facts>` block in a raw reply.
 * Malformed JSON is reported as `ok: false` so the caller keeps the previous
 * facts instead of wiping them (plan 43).
 */
export function parseFactsBlock(raw: string): ParsedFacts | null {
  if (blockStart(raw) < 0) return null;
  const payload = readBlockPayload(raw);
  if (!payload || typeof payload !== 'object') {
    return { facts: emptyAreaFacts(), reported: {}, asked: [], ok: false };
  }
  const source = (payload as { facts?: unknown }).facts ?? payload;
  const askedRaw = (payload as { asked?: unknown }).asked;
  const asked = Array.isArray(askedRaw)
    ? askedRaw.filter(isCounselorArea)
    : [];
  const reported: Partial<AreaFacts> = {};
  for (const area of COUNSELOR_AREAS) {
    if (!source || typeof source !== 'object') break;
    const items = (source as Record<string, unknown>)[area];
    if (items === undefined || items === null) continue;
    reported[area] = cleanItems(items);
  }
  return { facts: readAreaFacts(source), reported, asked, ok: true };
}

/**
 * The reply with the hidden block removed. A block that started but never
 * closed (a cut-off stream) is removed from its open tag to the end, and a stray
 * closing tag never shows either: the student never sees protocol text.
 */
export function stripFacts(raw: string): string {
  const start = blockStart(raw);
  const visiblePart = start >= 0 ? raw.slice(0, start) : raw;
  return visiblePart.replace(FACTS_CLOSE_ALL, '').trim();
}

/**
 * For streaming: also hides a facts block that has started but not finished
 * ("<", "<fac", "<facts>{\"facts\":{…"). Control tags from older sessions are
 * stripped the same way they always were.
 */
export function hidePartialFacts(text: string): string {
  const open = text.search(FACTS_OPEN);
  if (open >= 0) {
    const close = FACTS_CLOSE.exec(text.slice(open));
    if (!close) return text.slice(0, open).trimEnd();
  }
  const lastLt = text.lastIndexOf('<');
  if (lastLt >= 0) {
    const tail = text.slice(lastLt).replace(/\s/g, '').toLowerCase();
    const openTag = '<facts>';
    const closeTag = '</facts>';
    if (
      tail.length <= openTag.length &&
      (openTag.startsWith(tail) || closeTag.startsWith(tail)) &&
      /^<[a-z/]*$/.test(tail)
    ) {
      return text.slice(0, lastLt).trimEnd();
    }
  }
  return text;
}

/** What the student sees, for a finished or in-flight raw reply. */
export function visibleCounselorReply(raw: string): string {
  return visibleReply(hidePartialFacts(stripFacts(raw)));
}

/** The reply stored in history: plain text, no block, no control tags, no half-typed tag. */
export function storableReply(raw: string): string {
  return stripReplyTags(hidePartialFacts(stripFacts(raw)));
}

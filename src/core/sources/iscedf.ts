/**
 * ISCED-F 2013 broad fields as the pivot between the Finder's English field-of-study phrases and
 * each national source's own taxonomy (plan W2.B2).
 *
 * Why a pivot: five sources, four different taxonomies (Parcoursup mentions in French, CRICOS's
 * ASCED broad fields, Studyinfo's Finnish national classification, DAAD's nine subject groups, and
 * Discover Uni's free text). Mapping every phrase to every taxonomy directly would be N×M rules;
 * mapping to ISCED-F 2013 level 1 once and then ISCED-F → source is 11 rows of data plus a small
 * per-source code list (`data/sources/iscedf.json`).
 *
 * The table is data, not code, so it can be extended without touching an adapter, and matching is
 * deterministic — no model calls, no network. Codes and per-source code lists were checked against
 * the live APIs on 2026-11-30:
 * - Finland's kansallinenkoulutusluokitus2016koulutusalataso1_XX *is* ISCED-F level 1, so the
 *   suffix is the ISCED-F code verbatim (verified against `/external/search/filters`, which returns
 *   the label "Information and Communication Technologies (ICT)" for `..._06`).
 * - CRICOS spells its ASCED broad fields as "<two digits> - <name>"; ASCED is not ISCED-F, so each
 *   ISCED-F field carries the ASCED codes it covers.
 * - DAAD exposes nine `subjectGroup` ids (1, 17, 56, 146, 193, 255, 273, 380, 381). Their meaning
 *   was read off the courses each group returns (see `daad.ts`).
 */
import raw from '../../../data/sources/iscedf.json';
import { normalizeName } from './disciplines';

export interface IscedField {
  code: string; // ISCED-F 2013 level 1, e.g. "06"
  name: string; // English label, as published
  keywords: string[]; // English phrases the Finder may send
  fr: string[]; // French stems/mentions, accent-free (Parcoursup `fl`)
  au: string[]; // CRICOS / ASCED broad field values
  daad: string[]; // DAAD subjectGroup ids
  fi: string; // Studyinfo kansallinenkoulutusluokitus2016koulutusalataso1 suffix
}

interface IscedFile {
  source: string;
  note: string;
  fields: IscedField[];
}

const file = raw as IscedFile;

export const ISCEDF_FIELDS: IscedField[] = file.fields;

/** English field names for a list of codes, in table order. */
export function iscedfLabels(codes: string[]): string[] {
  const wanted = new Set(codes);
  return ISCEDF_FIELDS.filter((f) => wanted.has(f.code)).map((f) => f.name);
}

// ---------------------------------------------------------------- English matching

function tokens(value: string): string[] {
  const normalized = normalizeName(value);
  return normalized ? normalized.split(' ') : [];
}

const keywordIndex: Array<{ code: string; tokens: string[]; name: string }> = ISCEDF_FIELDS.flatMap(
  (field) =>
    field.keywords.map((keyword) => ({
      code: field.code,
      tokens: tokens(keyword),
      name: keyword,
    })),
);

/**
 * Resolves English field-of-study phrases to ISCED-F codes, ordered by match score then code.
 * Same rule as the Bachelorsportal discipline matcher: a phrase matches a keyword when one's
 * tokens all appear in the other; the score is the overlap ratio, so "computer science" beats the
 * generic "science" keyword for the same phrase.
 */
export function matchIscedf(phrases: string[]): string[] {
  const scores = new Map<string, number>();
  for (const phrase of phrases) {
    const phraseTokens = new Set(tokens(phrase));
    if (phraseTokens.size === 0) continue;
    for (const keyword of keywordIndex) {
      const everyPhraseTokenInKeyword = [...phraseTokens].every((t) => keyword.tokens.includes(t));
      const everyKeywordTokenInPhrase = keyword.tokens.every((t) => phraseTokens.has(t));
      if (!everyPhraseTokenInKeyword && !everyKeywordTokenInPhrase) continue;
      const matched = keyword.tokens.filter((t) => phraseTokens.has(t)).length;
      const score = matched / Math.max(phraseTokens.size, keyword.tokens.length);
      const previous = scores.get(keyword.code) ?? 0;
      if (score > previous) scores.set(keyword.code, score);
    }
  }
  return [...scores.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1))
    .map(([code]) => code);
}

// ---------------------------------------------------------------- French matching

const frenchIndex: Array<{ code: string; phrase: string; pattern: RegExp }> = ISCEDF_FIELDS.flatMap(
  (field) =>
    field.fr.map((phrase) => {
      const normalized = normalizeName(phrase);
      // Word-start match over the normalized (accent-free, punctuation-free) text: "informatique"
      // matches "Automatisme et Informatique Industrielle", "sport" matches "sportives" but not
      // "transport", because the prefix must start a word.
      const pattern = new RegExp(`(^| )${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
      return { code: field.code, phrase: normalized, pattern };
    }),
);

/**
 * Resolves one Parcoursup mention ("L1 - Informatique", "BUT - Cybersécurité") to ISCED-F codes.
 * Returns every field whose French keywords appear in the text, in table order.
 */
export function matchIscedfFrench(text: string): string[] {
  const normalized = ` ${normalizeName(text)} `;
  const codes = new Set<string>();
  for (const entry of frenchIndex) {
    if (entry.pattern.test(normalized)) codes.add(entry.code);
  }
  return ISCEDF_FIELDS.map((f) => f.code).filter((code) => codes.has(code));
}

// ---------------------------------------------------------------- per-source code lists

/** CRICOS `Field of Education 1 Broad Field` values covering the given ISCED-F codes. */
export function auBroadFields(codes: string[]): string[] {
  return collect(codes, (field) => field.au);
}

/** DAAD `subjectGroup[]` ids covering the given ISCED-F codes. */
export function daadSubjectGroups(codes: string[]): string[] {
  return collect(codes, (field) => field.daad);
}

/** Studyinfo `koulutusala` koodiUri values covering the given ISCED-F codes. */
export function fiKoulutusala(codes: string[]): string[] {
  return collect(codes, (field) => [
    `kansallinenkoulutusluokitus2016koulutusalataso1_${field.fi}`,
  ]);
}

/** Parcoursup French keywords for the given ISCED-F codes, deduped, table order. */
export function frKeywords(codes: string[]): string[] {
  return collect(codes, (field) => field.fr);
}

function collect(codes: string[], pick: (field: IscedField) => string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const field of ISCEDF_FIELDS) {
    if (!codes.includes(field.code)) continue;
    for (const value of pick(field)) {
      if (!seen.has(value)) {
        seen.add(value);
        out.push(value);
      }
    }
  }
  return out;
}

/**
 * The field labels to store in `ProgrammeRow.fields` when a source does not carry its own
 * (Studyinfo hits carry a degree name, not a subject). Falls back to the query's own phrasing.
 */
export function fieldLabelsFor(codes: string[], fallback: string[]): string[] {
  const labels = iscedfLabels(codes);
  return labels.length > 0 ? labels : fallback;
}

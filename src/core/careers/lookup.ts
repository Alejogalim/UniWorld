/**
 * Deterministic occupation lookup over the bundled career-facts table.
 *
 * No AI and no network: the table is decoded once, every label and alias is
 * normalized with the shared matcher (lowercase, diacritics stripped), and a
 * query is scored against exact labels, aliases and token overlap. Equally
 * good matches are ordered by BLS employment so the generic occupation
 * ("Registered nurses") outranks a niche one ("Nurse anesthetists").
 *
 * This module is data-free so tests can inject small fixtures; the bundled
 * table is wired in by ./index.ts.
 */
import type { CareerFacts, UiLang } from '../contracts';
import { normalizeText } from '../normalize';
import type { CareerMatch, CareerRecord, CareerSynonym, OccupationTuple } from './types';

/** An alias match is worth less than the occupation's own label. */
const ALT_WEIGHT = 0.9;
/** Preferred labels win ties against aliases on another occupation. */
const LABEL_BONUS = 0.05;
/** A query word that is the label's head noun ("veterinario general"). */
const HEAD_BONUS = 0.04;

/** Plural endings that count as the same word ("nurse"/"nurses", "director"/"directores"). */
const INFLECTIONS: Record<string, true> = { s: true, es: true, e: true };

interface IndexedEntry {
  norm: string;
  tokens: string[];
}

interface IndexedRecord {
  record: CareerRecord;
  labels: IndexedEntry[];
  alts: IndexedEntry[];
}

export function decodeOccupations(tuples: OccupationTuple[]): CareerRecord[] {
  return tuples.map((tuple) => ({
    id: tuple[0],
    onet: tuple[1],
    esco: tuple[2],
    isco: tuple[3],
    label: {
      en: tuple[4],
      ...(tuple[5] ? { es: tuple[5] } : {}),
      ...(tuple[6] ? { vi: tuple[6] } : {}),
    },
    alts: tuple[7],
    tasks: tuple[8],
    tasksEs: tuple[9],
    entryEducation: tuple[10],
    outlook: tuple[11],
    employment: tuple[12],
  }));
}

/**
 * Adds the other Spanish gender to a token ("enfermero" also matches
 * "enfermera", "profesor" also "profesora"). Done at index time so a query in
 * either gender finds the label, and English words ending in -o/-a are not
 * treated as Spanish.
 */
function withGenderVariants(tokens: string[]): string[] {
  const variants = [...tokens];
  for (const token of tokens) {
    const last = token[token.length - 1];
    if (token.length >= 5 && last === 'o') variants.push(`${token.slice(0, -1)}a`);
    else if (token.length >= 5 && last === 'a') variants.push(`${token.slice(0, -1)}o`);
    else if (token.length >= 6 && token.endsWith('or')) variants.push(`${token}a`);
    else if (token.length >= 6 && token.endsWith('ora')) variants.push(token.slice(0, -1));
  }
  return variants;
}

/**
 * ESCO Spanish labels come as "masculine/feminine" pairs; the first form is
 * the label, and the other gender is added as an index token.
 */
function indexEntry(value: string): IndexedEntry {
  const norm = normalizeText(value.split('/')[0] ?? value);
  return { norm, tokens: norm ? withGenderVariants(norm.split(' ')) : [] };
}

function labelFor(record: CareerRecord, lang: UiLang): string {
  if (lang === 'es') return record.label.es ?? record.label.en;
  if (lang === 'vi') return record.label.vi ?? record.label.en;
  return record.label.en;
}

function escoConceptUri(uuid: string): string {
  return `http://data.europa.eu/esco/occupation/${uuid}`;
}

/**
 * Same word, allowing a plural or Spanish gender ending: "nurse"/"nurses",
 * "director"/"directora". Plain prefixes are rejected so "nurse" does not
 * match "nursery".
 */
export function sameWord(queryToken: string, labelToken: string): boolean {
  if (queryToken === labelToken) return true;
  const longer = queryToken.length >= labelToken.length ? queryToken : labelToken;
  const shorter = longer === queryToken ? labelToken : queryToken;
  if (shorter.length < 4 || !longer.startsWith(shorter)) return false;
  return INFLECTIONS[longer.slice(shorter.length)] === true;
}

interface QueryShape {
  norm: string;
  tokens: string[];
  /** IDF of each query token; rare words ("software") outweigh "de". */
  weights: number[];
  totalWeight: number;
}

function scoreEntry(
  query: QueryShape,
  entry: IndexedEntry,
  weight: number,
  primary: boolean,
): number {
  let base = 0;
  if (entry.norm === query.norm) base = 1;
  else {
    let matched = 0;
    for (let at = 0; at < query.tokens.length; at++) {
      const token = query.tokens[at] as string;
      if (entry.tokens.some((labelToken) => sameWord(token, labelToken))) {
        matched += query.weights[at] as number;
      }
    }
    const fraction = matched / query.totalWeight;
    if (fraction === 1) {
      // All query words are in the label; the shorter the label the better.
      base = 0.75 + 0.2 * Math.min(1, query.tokens.length / Math.max(1, entry.tokens.length));
    } else if (fraction >= 0.5) base = 0.5 * fraction;
  }
  if (base === 0) return 0;
  const head = entry.tokens[0];
  const headMatch = head !== undefined && query.tokens.some((token) => sameWord(token, head));
  const bonus = primary ? LABEL_BONUS + (headMatch ? HEAD_BONUS : 0) : 0;
  return Math.min(1, base * weight + bonus);
}

/** Strips one plural ending so "nurse"/"nurses" share an index key. */
function stem(token: string): string {
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
  if (token.length > 3 && token.endsWith('e')) return token.slice(0, -1);
  return token;
}

export interface CareerIndex {
  /** Number of occupations in the index. */
  readonly size: number;
  find(query: string, lang: UiLang, limit?: number): CareerMatch[];
  facts(id: string, lang?: UiLang): CareerFacts;
}

export function createCareerIndex(
  records: CareerRecord[],
  synonyms: readonly CareerSynonym[] = [],
): CareerIndex {
  const indexed: IndexedRecord[] = records.map((record) => ({
    record,
    labels: [record.label.en, record.label.es, record.label.vi]
      .filter((label): label is string => Boolean(label))
      .map(indexEntry),
    alts: record.alts.map(indexEntry).filter((entry) => entry.norm.length > 0),
  }));
  const byId = new Map<string, CareerRecord>();
  for (const record of records) {
    if (byId.has(record.id)) throw new Error(`Duplicate career id: ${record.id}`);
    byId.set(record.id, record);
  }

  // Whole-query overrides for curated LatAm terms. Resolved to a record here so
  // a stale label fails at index build (and in tests) instead of silently
  // degrading a lookup.
  const byLabel = new Map<string, CareerRecord>();
  for (const record of records) byLabel.set(record.label.en, record);
  const pinned = new Map<string, CareerRecord>();
  for (const synonym of synonyms) {
    const target = byLabel.get(synonym.label);
    if (target === undefined) {
      throw new Error(`Career synonym "${synonym.query}" targets unknown label "${synonym.label}"`);
    }
    const key = normalizeText(synonym.query);
    if (!key) throw new Error(`Career synonym "${synonym.query}" normalizes to nothing`);
    if (pinned.has(key)) throw new Error(`Duplicate career synonym: ${synonym.query}`);
    pinned.set(key, target);
  }

  // Document frequency over every label and alias: "de" is common, "software"
  // is rare, so a matched "software" says more about the occupation.
  const frequency = new Map<string, number>();
  let entryCount = 0;
  for (const entry of indexed) {
    for (const variant of [...entry.labels, ...entry.alts]) {
      entryCount++;
      for (const token of new Set(variant.tokens)) {
        frequency.set(token, (frequency.get(token) ?? 0) + 1);
      }
    }
  }
  const idf = new Map<string, number>();
  for (const [token, count] of frequency) idf.set(token, Math.log(1 + entryCount / count));
  const unknownWeight = Math.log(1 + entryCount);

  // Candidate index: a query only scores occupations that share a token (or a
  // plural stem) with it, which keeps a lookup well under a millisecond.
  const exactIndex = new Map<string, number[]>();
  const stemIndex = new Map<string, number[]>();
  const indexToken = (map: Map<string, number[]>, key: string, record: number): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [record]);
    else if (list[list.length - 1] !== record) list.push(record);
  };
  for (let record = 0; record < indexed.length; record++) {
    const tokens = new Set<string>();
    for (const variant of [...(indexed[record] as IndexedRecord).labels, ...(indexed[record] as IndexedRecord).alts]) {
      for (const token of variant.tokens) tokens.add(token);
    }
    for (const token of tokens) {
      indexToken(exactIndex, token, record);
      indexToken(stemIndex, stem(token), record);
    }
  }

  function find(query: string, lang: UiLang, limit = 8): CareerMatch[] {
    const queryNorm = normalizeText(query);
    if (!queryNorm) return [];
    const tokens = queryNorm.split(' ');
    const weights = tokens.map((token) => idf.get(token) ?? unknownWeight);
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    const shape: QueryShape = { norm: queryNorm, tokens, weights, totalWeight };
    // A word can only matter if it alone could reach the 0.5 score floor: every
    // word below totalWeight / (2 * tokens.length) is below the floor, and all
    // of them together weigh less than half the query, so they cannot lift an
    // entry above it. Leaving "de" out of the candidate set is what keeps a
    // phrase lookup fast.
    const threshold = totalWeight / (2 * tokens.length);
    const searched = tokens.filter((_, at) => (weights[at] ?? 0) > threshold);
    const candidates = new Set<number>();
    for (const token of searched.length > 0 ? searched : tokens) {
      for (const record of exactIndex.get(token) ?? []) candidates.add(record);
      for (const record of stemIndex.get(stem(token)) ?? []) candidates.add(record);
    }
    const scored: { record: CareerRecord; score: number; label: string }[] = [];
    for (const position of candidates) {
      const entry = indexed[position] as IndexedRecord;
      let best = 0;
      for (const label of entry.labels) {
        best = Math.max(best, scoreEntry(shape, label, 1, true));
      }
      for (const alt of entry.alts) {
        best = Math.max(best, scoreEntry(shape, alt, ALT_WEIGHT, false));
      }
      if (best > 0) {
        scored.push({ record: entry.record, score: best, label: labelFor(entry.record, lang) });
      }
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        b.record.employment - a.record.employment ||
        a.label.localeCompare(b.label) ||
        a.record.id.localeCompare(b.record.id),
    );
    const override = pinned.get(queryNorm);
    if (override !== undefined) {
      const at = scored.findIndex((match) => match.record.id === override.id);
      const hit = (at >= 0 ? scored.splice(at, 1)[0] : undefined) ?? {
        record: override,
        score: 1,
        label: labelFor(override, lang),
      };
      hit.score = 1;
      scored.unshift(hit);
    }
    return scored.slice(0, limit).map((match) => ({
      id: match.record.id,
      label: match.label,
      score: Math.round(match.score * 1000) / 1000,
    }));
  }

  function facts(id: string, lang: UiLang = 'en'): CareerFacts {
    const record = byId.get(id);
    if (!record) throw new Error(`Unknown career id: ${id}`);
    const occupation: CareerFacts['occupation'] = { label: labelFor(record, lang) };
    if (record.onet) occupation.onet = record.onet;
    if (record.esco) occupation.esco = escoConceptUri(record.esco);
    return {
      occupation,
      // Spanish students get the ESCO Spanish definition; O*NET has no
      // Spanish task statements. Without one, the English tasks stay.
      tasks: lang === 'es' && record.tasksEs.length > 0 ? record.tasksEs : record.tasks,
      entryEducation: record.entryEducation,
      outlook: record.outlook,
      sourceUrl: record.onet
        ? `https://www.onetonline.org/link/summary/${record.onet}`
        : escoConceptUri(record.esco ?? record.id),
    };
  }

  return { size: records.length, find, facts };
}

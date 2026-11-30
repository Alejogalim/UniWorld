/**
 * Bachelorsportal discipline taxonomy (the API's `di` filter values) and deterministic English
 * matching. No AI: the Finder's field-of-study string is normalised and matched against the
 * taxonomy names, then a small alias table covers common synonyms.
 *
 * `data/sources/bp-disciplines.json` was extracted once from the omnisearch web client, which
 * carries the full 15 parent + 283 sub-discipline list. Re-extract only if BP changes the ids.
 */
import raw from '../../../data/sources/bp-disciplines.json';

export interface BpDiscipline {
  id: string;
  name: string;
  parentId?: string;
}

interface DisciplineFile {
  parents: Array<{ id: string; name: string }>;
  disciplines: Array<{ id: string; name: string; parentId: string }>;
  aliases: Record<string, string>;
}

const data = raw as DisciplineFile;

export const BP_PARENT_DISCIPLINES: BpDiscipline[] = data.parents.map((p) => ({
  id: p.id,
  name: p.name,
}));

export const BP_DISCIPLINES: BpDiscipline[] = [
  ...BP_PARENT_DISCIPLINES,
  ...data.disciplines.map((d) => ({ id: d.id, name: d.name, parentId: d.parentId })),
];

const byId = new Map(BP_DISCIPLINES.map((d) => [d.id, d]));

export function disciplineById(id: string): BpDiscipline | undefined {
  return byId.get(id);
}

export function disciplineName(id: string): string | undefined {
  return byId.get(id)?.name;
}

/** Lowercase, accent-free, `&` → `and`, punctuation → spaces. */
export function normalizeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function tokens(value: string): string[] {
  const normalized = normalizeName(value);
  return normalized ? normalized.split(' ') : [];
}

const aliasById = new Map<string, string>();
for (const [alias, id] of Object.entries(data.aliases)) {
  aliasById.set(normalizeName(alias), id);
}

// Exact normalized name → id. Parents win over sub-disciplines when names collide (they do not
// today, but the ordering makes the behaviour explicit).
const nameToId = new Map<string, string>();
for (const d of [...BP_DISCIPLINES].sort((a, b) => Number(a.id) - Number(b.id))) {
  const key = normalizeName(d.name);
  if (!nameToId.has(key)) nameToId.set(key, d.id);
}

/**
 * Resolves one English field-of-study phrase to discipline ids, most specific first.
 * Exact name and alias matches win; otherwise a phrase whose tokens all appear in a taxonomy
 * name (or vice versa) is accepted, preferring the shortest name and then the lowest id.
 */
export function matchDiscipline(phrase: string): string[] {
  const normalized = normalizeName(phrase);
  if (!normalized) return [];

  const exact = nameToId.get(normalized);
  if (exact) return [exact];

  const alias = aliasById.get(normalized);
  if (alias) return [alias];

  const phraseTokens = new Set(tokens(normalized));
  const candidates: Array<{ id: string; name: string; score: number }> = [];
  for (const d of BP_DISCIPLINES) {
    const nameTokens = tokens(d.name);
    if (nameTokens.length === 0) continue;
    const everyPhraseTokenInName = [...phraseTokens].every((t) => nameTokens.includes(t));
    const everyNameTokenInPhrase = nameTokens.every((t) => phraseTokens.has(t));
    if (!everyPhraseTokenInName && !everyNameTokenInPhrase) continue;
    const matched = nameTokens.filter((t) => phraseTokens.has(t)).length;
    const score = matched / Math.max(phraseTokens.size, nameTokens.length);
    candidates.push({ id: d.id, name: d.name, score });
  }
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const byLength = a.name.length - b.name.length;
    if (byLength !== 0) return byLength;
    return Number(a.id) - Number(b.id);
  });
  return candidates.length > 0 ? [candidates[0].id] : [];
}

/** All ids for a list of English field names, deduped and deterministic. */
export function matchDisciplines(fields: string[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    for (const id of matchDiscipline(field)) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

/** Human labels BP itself uses for the selected ids, for `ProgrammeRow.fields`. */
export function disciplineLabels(ids: string[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const name = disciplineName(id);
    if (name && !seen.has(name)) {
      seen.add(name);
      labels.push(name);
    }
  }
  return labels;
}

// ---------------------------------------------------------------- degree type (`dg`)

const DEGREE_PATTERNS: Array<[RegExp, string]> = [
  [/\bb\.?\s?sc\b|\bbachelor of science\b/, 'bsc'],
  [/\bb\.?\s?a\b|\bbachelor of arts\b/, 'ba'],
  [/\bb\.?\s?eng\b|\bbachelor of engineering\b/, 'beng'],
  [/\bbba\b|\bbachelor of business administration\b/, 'bba'],
  [/\bll\.?\s?b\b|\bbachelor of laws\b/, 'llb'],
  [/\bb\.?\s?mus\b|\bbachelor of music\b/, 'bmus'],
  [/\bbfa\b|\bbachelor of fine arts\b/, 'bfa'],
];

/**
 * Maps only unambiguous degree keywords to the API's `dg` values. Subject keywords ("computer
 * science") are handled by `matchDisciplines`, not here.
 */
export function matchDegreeTypes(keywords: string[]): string[] {
  const found = new Set<string>();
  for (const keyword of keywords) {
    const normalized = ` ${normalizeName(keyword)} `;
    for (const [pattern, code] of DEGREE_PATTERNS) {
      if (pattern.test(normalized)) found.add(code);
    }
  }
  return [...found].sort();
}

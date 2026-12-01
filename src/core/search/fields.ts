/**
 * From the student's career words to English field-of-study names for the sources.
 *
 * Deterministic first: the counselor already hands over `fieldOfStudy` and `degreeKeywords` when
 * its cards carry them. Otherwise the career titles are looked up in the bundled O*NET/ESCO table
 * and mapped to broad fields by occupation. One cheap `plan`-job AI call is made only when nothing
 * maps, so a search never depends on a key to find a field.
 */
import type { Profile, SearchInput } from '../contracts';
import { loadCareerTable } from '../careers';
import { callJson } from '../ai/json';
import { createJobClient } from '../ai/index';
import { fieldDerivationPrompt } from '../ai/prompts';
import type { TokenUsage } from '../ai/types';
import type { CoreDeps, Logger } from '../ports';
import { fieldDerivationSchema } from '../schemas';

interface DerivedFields {
  fieldOfStudy: string[];
  degreeKeywords: string[];
  aiCalls: number;
}

/**
 * Occupation → broad academic field. The label rule wins; the O*NET-SOC two-digit family is the
 * fallback for rows whose label is unfamiliar. Both are real data, no model.
 */
const LABEL_FIELDS: Array<[RegExp, string]> = [
  [/\b(nurs\w*|midwif\w*)\b/i, 'Nursing'],
  [/\b(physician\w*|surgeon\w*|dentist\w*|pharmac\w*|veterinar\w*|medical|health\w*|therap\w*|paramedic|radiolog\w*|optometr\w*)\b/i, 'Medicine'],
  [/\b(law|lawyer\w*|judge\w*|legal|attorney\w*|solicitor\w*|barrister\w*|paralegal)\b/i, 'Law'],
  [/\bpsycholog\w*/i, 'Psychology'],
  [/\b(computer\w*|software\w*|data scien\w*|information technology|network\w*|cyber\w*|web\w*|database\w*|machine learning|artificial intelligence)\b/i, 'Computer Science'],
  [/\b(engineer\w*|architect\w*|surveyor\w*)\b/i, 'Engineering'],
  [/\b(teacher\w*|lecturer\w*|educat\w*)\b/i, 'Education'],
  [/\b(account\w*|financ\w*|econom\w*|audit\w*|bank\w*|insurance|statistic\w*)\b/i, 'Economics'],
  [/\b(business\w*|management|manager\w*|marketing|sales|entrepreneur\w*|human resources|logistic\w*|administrat\w*)\b/i, 'Business'],
  [/\b(design\w*|artist\w*|illustrat\w*|animat\w*|photograph\w*|fashion|interior)\b/i, 'Design'],
  [/\b(journal\w*|editor\w*|writer\w*|media\w*|broadcast\w*|public relations)\b/i, 'Journalism'],
  [/\b(social work\w*|sociolog\w*|politic\w*|criminolog\w*|anthropolog\w*|counsel\w*)\b/i, 'Social Sciences'],
  [/\b(agricultur\w*|forestry|farming)\b/i, 'Agriculture'],
  [/\b(hotel\w*|tourism|hospitality|chef\w*|sport\w*|recreation)\b/i, 'Hospitality'],
  [/\b(biolog\w*|chemist\w*|physicist\w*|mathematic\w*|geolog\w*|environment\w*|scientist\w*)\b/i, 'Natural Sciences'],
];

/** O*NET-SOC two-digit families → the same broad fields. */
const SOC_FIELDS: Record<string, string> = {
  '11': 'Business',
  '13': 'Business',
  '15': 'Computer Science',
  '17': 'Engineering',
  '19': 'Natural Sciences',
  '21': 'Social Sciences',
  '23': 'Law',
  '25': 'Education',
  '27': 'Design',
  '29': 'Medicine',
  '31': 'Medicine',
  '33': 'Social Sciences',
  '35': 'Hospitality',
  '37': 'Hospitality',
  '39': 'Social Sciences',
  '41': 'Business',
  '43': 'Business',
  '45': 'Agriculture',
  '47': 'Engineering',
  '49': 'Engineering',
  '51': 'Medicine',
  '53': 'Business',
  '55': 'Business',
};

function fieldOfOccupation(id: string, label: string): string | null {
  for (const [pattern, field] of LABEL_FIELDS) {
    if (pattern.test(label)) return field;
  }
  const family = /^(\d{2})-\d{4}/.exec(id)?.[1];
  return family ? (SOC_FIELDS[family] ?? null) : null;
}

/** Deterministic fields for the career titles, deduped, in input order. */
export async function fieldsFromCareers(careers: string[]): Promise<string[]> {
  const table = await loadCareerTable();
  const fields: string[] = [];
  for (const career of careers) {
    const trimmed = career.trim();
    if (!trimmed) continue;
    const [match] = table.find(trimmed, 'en', 1);
    const field = match ? fieldOfOccupation(match.id, match.label) : null;
    if (field && !fields.includes(field)) fields.push(field);
    if (fields.length >= 3) break;
  }
  return fields;
}

export interface DeriveOptions {
  deps: CoreDeps;
  signal?: AbortSignal;
  logger?: Logger;
  onUsage?: (usage: TokenUsage) => void;
}

/**
 * `fieldOfStudy`/`degreeKeywords` from the counselor hand-off win; otherwise the deterministic
 * map; otherwise one AI `plan` call. When even that fails, the career titles are used verbatim so
 * the search still runs against real listings.
 */
export async function deriveFields(
  input: SearchInput,
  profile: Profile | null,
  options: DeriveOptions,
): Promise<DerivedFields> {
  const handedFields = (input.fieldOfStudy ?? []).map((f) => f.trim()).filter(Boolean);
  const handedKeywords = (input.degreeKeywords ?? []).map((f) => f.trim()).filter(Boolean);
  if (handedFields.length > 0) {
    return {
      fieldOfStudy: handedFields,
      degreeKeywords: handedKeywords.length > 0 ? handedKeywords : handedFields,
      aiCalls: 0,
    };
  }

  const derived = await fieldsFromCareers(input.careers);
  if (derived.length > 0) {
    return {
      fieldOfStudy: derived,
      degreeKeywords: handedKeywords.length > 0 ? handedKeywords : derived,
      aiCalls: 0,
    };
  }

  if (!profile) {
    return { fieldOfStudy: input.careers.slice(0, 3), degreeKeywords: handedKeywords, aiCalls: 0 };
  }

  try {
    const { client } = await createJobClient(options.deps, 'plan', null, undefined, options.signal);
    const parsed = await callJson({
      schema: fieldDerivationSchema,
      messages: fieldDerivationPrompt(input.careers, profile),
      complete: (messages, attempt) =>
        client.chat(messages, {
          json: true,
          temperature: 0.1,
          maxTokens: attempt === 0 ? 400 : 800,
          reasoning: 'low',
          signal: options.signal,
          onUsage: options.onUsage,
        }),
      logger: options.logger,
    });
    return {
      fieldOfStudy: parsed.fieldOfStudy,
      degreeKeywords: parsed.degreeKeywords.length > 0 ? parsed.degreeKeywords : parsed.fieldOfStudy,
      aiCalls: 1,
    };
  } catch (error) {
    options.logger?.warn?.(
      `Field derivation fell back to the career titles: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { fieldOfStudy: input.careers.slice(0, 3), degreeKeywords: handedKeywords, aiCalls: 0 };
  }
}

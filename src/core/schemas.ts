import { z } from 'zod';

/**
 * Zod schemas for every AI JSON response. They intentionally mirror
 * `contracts.ts` but only describe what the model returns; `checkedAt`,
 * `sourceKind` and ids are filled in by code, never trusted from the model.
 */

const nullableString = z.string().nullable();

export function aiFactSchema<T extends z.ZodTypeAny>(value: T) {
  return z.object({
    value: value.nullable(),
    sourceUrl: nullableString,
    quote: nullableString,
  });
}

export const aiStringFactSchema = aiFactSchema(z.string());
/**
 * Models sometimes answer a string where the schema wants a string array
 * (`languages`, `exams`). Coerce a lone string to a one-item array instead of
 * rejecting the whole reply.
 */
const stringOrArray = z.preprocess(
  (value) =>
    value === null || value === undefined
      ? value
      : typeof value === 'string'
        ? [value]
        : value,
  z.array(z.string()),
);
export const aiStringArrayFactSchema = aiFactSchema(stringOrArray);

export type AiStringFact = z.infer<typeof aiStringFactSchema>;
export type AiStringArrayFact = z.infer<typeof aiStringArrayFactSchema>;

// ---------- Counselor careers v2 (plan 43) ----------
export const careerScoresSchema = z.object({
  passions: z.number().min(0).max(10),
  strengths: z.number().min(0).max(10),
  goals: z.number().min(0).max(10),
  earning: z.number().min(0).max(10),
});

export const careerKindSchema = z.enum(['safe', 'fit', 'stretch']);

/**
 * One streamed career idea. The model never writes `overall` or `fitBreakdown`:
 * code computes them from the sliders, so a card cannot claim a fit it does not
 * have.
 */
export const careerIdeaSchema = z.object({
  title: z.string().min(2).max(120),
  summary: z.string().min(10).max(600),
  whyYou: z.string().min(10).max(600),
  kind: careerKindSchema,
  nextSteps: z.array(z.string().min(3).max(240)).min(1).max(4),
  fieldOfStudy: z.string().min(2).max(120),
  degreeKeywords: z.array(z.string().min(2).max(80)).min(1).max(8),
  scores: careerScoresSchema,
});

/** Wire shape for structured output: no preprocess/transforms, so it converts to JSON Schema. */
export const careerIdeasWireSchema = z.object({
  careers: z.array(careerIdeaSchema),
});

export const careerIdeasSchema = z.object({
  careers: z.preprocess((value) => value ?? [], z.array(careerIdeaSchema).min(1).max(5)),
});

export type CareerIdeaAI = z.infer<typeof careerIdeaSchema>;
export type CareerIdeasAI = z.infer<typeof careerIdeasSchema>;

// ---------- Counselor facts (plan 43) ----------
export const COUNSELOR_AREA_VALUES = [
  'interests',
  'strengths',
  'values',
  'workStyle',
  'limits',
  'timeline',
  'familyPressure',
  'afterSchool',
] as const;

const areaFactsSchema = z.record(
  z.enum(COUNSELOR_AREA_VALUES),
  z.array(z.string()).transform((items) =>
    items
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 5),
  ),
);

/** The stored profile shape; unknown or extra keys are dropped, never fatal. */
export const counselorFactsSchema = z.object({
  facts: areaFactsSchema,
  covered: z.array(z.enum(COUNSELOR_AREA_VALUES)).default([]),
  updatedAt: z.string(),
});

export const counselorWeightsSchema = z.object({
  passions: z.number().min(1).max(10),
  strengths: z.number().min(1).max(10),
  goals: z.number().min(1).max(10),
  earning: z.number().min(1).max(10),
});

// ---------- Finder: field derivation and ranking (plan W3.A) ----------
/** The one cheap `plan` call, used only when no career maps to a field of study in code. */
export const fieldDerivationSchema = z.object({
  fieldOfStudy: z
    .preprocess(
      (value) => (typeof value === 'string' ? [value] : (value ?? [])),
      z.array(z.string().min(2).max(120)).min(1).max(3),
    ),
  degreeKeywords: z.preprocess(
    (value) => (typeof value === 'string' ? [value] : (value ?? [])),
    z.array(z.string().min(2).max(80)).max(8),
  ),
});

export type FieldDerivationAI = z.infer<typeof fieldDerivationSchema>;

/** Ranking may only reorder and explain rows it was given: ids, one career score and one line. */
export const programmeRankItemSchema = z.object({
  id: z.string().min(1),
  career: z.number().min(0).max(1),
  whyFits: z.string().min(3).max(240),
});

export const programmeRankSchema = z.object({
  items: z.preprocess((value) => value ?? [], z.array(programmeRankItemSchema).max(60)),
});

/** Wire shape for structured output: no transforms, so it converts to JSON Schema. */
export const programmeRankWireSchema = z.object({
  items: z.array(programmeRankItemSchema),
});

export type ProgrammeRankAI = z.infer<typeof programmeRankSchema>;
export type ProgrammeRankItemAI = z.infer<typeof programmeRankItemSchema>;

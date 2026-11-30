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

/**
 * Models sometimes send the whole fact as `null` instead of
 * `{ value: null, sourceUrl: null, quote: null }`. Treat both as "not found".
 */
function allowsNullFact<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (value) =>
      value === null || value === undefined
        ? { value: null, sourceUrl: null, quote: null }
        : value,
    schema,
  );
}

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

// ---------- Finder: query plan (Design §7.3 step 1) ----------
export const queryPlanSchema = z.object({
  queries: z.preprocess(
    (value) => value ?? [],
    z
      .array(
        z.object({
          query: z.string().min(3).max(240),
          purpose: z.string().max(160).optional(),
        }),
      )
      .min(2)
      .max(3),
  ),
});

export type QueryPlanAI = z.infer<typeof queryPlanSchema>;

// ---------- Finder: extraction (Design §7.3 step 3) ----------
export const candidateSchema = z.object({
  name: z.string().min(2).max(200),
  country: z.string().max(80).nullable().optional(),
  countryCode: z.string().length(2).nullable().optional(),
  city: z.string().max(120).nullable().optional(),
  programName: z.preprocess(
    (value) => (value === null || value === undefined ? '' : value),
    z.string().max(200),
  ),
  /** Filled by code from the fetched programme page, never trusted from the model. */
  programUrl: z.string().nullable().optional(),
  programQuote: z.string().nullable().optional(),
  /** Evidence-backed languages of instruction. */
  languages: allowsNullFact(aiStringArrayFactSchema),
  /** Flat list derived from `languages`; kept for the Design shape. */
  instructionLanguages: z.preprocess(
    (value) => (value === null || value === undefined ? [] : value),
    z.array(z.string()),
  ),
  tuition: allowsNullFact(aiStringFactSchema),
  overview: allowsNullFact(aiStringFactSchema),
  /** Optional sourced requirement for the language of instruction. */
  languageRequirement: allowsNullFact(aiStringFactSchema).optional(),
  sourceUrls: z.preprocess(
    (value) => (value === null || value === undefined ? [] : value),
    z.array(z.string()),
  ),
});

export const extractionSchema = z.object({
  candidates: z.preprocess((value) => value ?? [], z.array(candidateSchema).max(40)),
});

export type ExtractedCandidate = z.infer<typeof candidateSchema>;
export type ExtractionAI = z.infer<typeof extractionSchema>;

// ---------- Finder: ranking (Design §7.3 step 5) ----------
export const admissionFitSchema = z.enum(['Reach', 'Match', 'Safety', 'Unknown']);

export const rankingItemSchema = z.object({
  rorId: z.string().min(1),
  career: z.number().min(0).max(1),
  admission: admissionFitSchema,
  language: z.number().min(0).max(1),
  cost: z.union([z.number().min(0).max(1), z.literal('depends_on_citizenship')]),
  whyFits: z.string().min(3).max(240),
});

export const rankingSchema = z.object({
  items: z.preprocess((value) => value ?? [], z.array(rankingItemSchema).max(40)),
});

export type RankingAI = z.infer<typeof rankingSchema>;
export type RankingItemAI = z.infer<typeof rankingItemSchema>;

// ---------- Finder: detail (Design §7.3) ----------
export const uniDetailAiSchema = z.object({
  overview: allowsNullFact(aiStringFactSchema),
  languages: allowsNullFact(aiStringArrayFactSchema),
  tuition: allowsNullFact(aiStringFactSchema),
  scholarships: allowsNullFact(aiStringFactSchema),
  deadlines: allowsNullFact(aiStringFactSchema),
  nextDeadline: allowsNullFact(aiStringFactSchema),
  exams: allowsNullFact(aiStringArrayFactSchema),
  requirements: allowsNullFact(aiStringFactSchema),
  applyUrl: allowsNullFact(aiStringFactSchema),
});

export type UniDetailAi = z.infer<typeof uniDetailAiSchema>;

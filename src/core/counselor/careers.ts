import type { CareerFacts, CareerIdea, CounselorWeights, UiLang } from '../contracts';
import { loadCareerTable } from '../careers';
import type { CareerIdeaAI } from '../schemas';

/** Slider dimensions, in the order the UI shows them. */
export const CAREER_DIMENSIONS = ['passions', 'strengths', 'goals', 'earning'] as const;

/**
 * Fit as the student's sliders say it: each dimension 0–100 and a weighted
 * overall. Computed here, never taken from the model, so the order of the cards
 * always matches the sliders the student can see.
 */
export function weightedFit(
  scores: CareerIdeaAI['scores'],
  weights: CounselorWeights,
): { fitBreakdown: Record<string, number>; overall: number } {
  const weightTotal = CAREER_DIMENSIONS.reduce((sum, key) => sum + (weights[key] ?? 0), 0);
  const fitBreakdown: Record<string, number> = {};
  for (const key of CAREER_DIMENSIONS) {
    fitBreakdown[key] = Math.round((scores[key] / 10) * 100);
  }
  const weighted =
    weightTotal > 0
      ? CAREER_DIMENSIONS.reduce((sum, key) => sum + scores[key] * (weights[key] ?? 0), 0) /
        (10 * weightTotal)
      : 0;
  return {
    fitBreakdown,
    overall: Math.round(Math.max(0, Math.min(1, weighted)) * 100),
  };
}

/** A model career plus the code-computed fit, ready for the store. */
export function toCareerIdea(
  ai: CareerIdeaAI,
  weights: CounselorWeights,
  batch: number,
): Omit<CareerIdea, 'id' | 'saved'> {
  const { fitBreakdown, overall } = weightedFit(ai.scores, weights);
  return {
    title: ai.title.trim(),
    summary: ai.summary.trim(),
    whyYou: ai.whyYou.trim(),
    kind: ai.kind,
    facts: null,
    nextSteps: ai.nextSteps.map((step) => step.trim()).filter(Boolean),
    fieldOfStudy: ai.fieldOfStudy.trim(),
    degreeKeywords: ai.degreeKeywords.map((keyword) => keyword.trim()).filter(Boolean),
    fitBreakdown,
    overall,
    batch,
  };
}

/**
 * The minimum score for table facts to land on a card: 0.9 is an exact
 * alternate title or a label holding every query word; partial token overlap
 * never passes 0.6, so a loose match leaves `facts` null.
 */
export const CONFIDENT_CAREER_MATCH = 0.9;

/**
 * Facts from the bundled occupation table for a model-written title, in the
 * student's UI language. The model never writes facts; a title that does not
 * match a row confidently simply gets none.
 */
export async function careerFactsForTitle(
  title: string,
  lang: UiLang = 'en',
): Promise<CareerFacts | null> {
  const table = await loadCareerTable();
  const [match] = table.find(title, lang, 1);
  if (!match || match.score < CONFIDENT_CAREER_MATCH) return null;
  return table.facts(match.id, lang);
}

/** Highest weighted fit first; ties keep the model's order (stable sort). */
export function sortByOverall(careers: readonly CareerIdea[]): CareerIdea[] {
  return [...careers].sort((a, b) => b.overall - a.overall);
}

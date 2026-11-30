/** Timing stats and the single quality score the baseline compares on. */

export interface ValuesSummary {
  count: number;
  min: number | null;
  p50: number | null;
  p95: number | null;
  mean: number | null;
}

/** Linear-interpolated percentile, so p50 on [1,2,3,4] is 2.5 rather than a rank step. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  const lowValue = sorted[low]!;
  const highValue = sorted[high]!;
  return lowValue + (highValue - lowValue) * (rank - low);
}

export function summarise(values: readonly number[]): ValuesSummary {
  if (values.length === 0) return { count: 0, min: null, p50: null, p95: null, mean: null };
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: values.length,
    min: Math.min(...values),
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    mean: total / values.length,
  };
}

export interface QualityInput {
  checksPassed: number;
  checksTotal: number;
  /** Mean of the judge's 1–5 scores normalized to 0..1; null when judging is off. */
  judgeMean: number | null;
  /** How many replies the judge graded. */
  judgedReplies: number;
}

export interface QualityResult {
  /** 0–100, one decimal. Higher is better. */
  score: number;
  checksRate: number;
  judgeRate: number | null;
}

/**
 * One number for the baseline: 45% deterministic checks (per reply plus
 * conversation-level expectations), 55% judge rubric mean. With judging off the
 * score is the checks rate alone, so the two are not comparable across runs —
 * the report records whether the judge ran.
 */
export function qualityScore(input: QualityInput): QualityResult {
  const checksRate = input.checksTotal === 0 ? 0 : input.checksPassed / input.checksTotal;
  const judgeRate = input.judgeMean === null || input.judgedReplies === 0 ? null : input.judgeMean;
  const combined = judgeRate === null ? checksRate : 0.45 * checksRate + 0.55 * judgeRate;
  return {
    score: Math.round(Math.min(1, Math.max(0, combined)) * 1000) / 10,
    checksRate,
    judgeRate,
  };
}

/** Round for display without inventing precision. */
export function roundMs(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

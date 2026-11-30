import type { HttpClient } from '../../src/core/ports';
import { OPENROUTER_BASE_URL } from '../../src/core/config';

/** Per-token prices in USD, from OpenRouter's public catalogue. */
export interface Pricing {
  promptPerToken: number;
  completionPerToken: number;
}

/**
 * Used only when the catalogue cannot be fetched. DeepSeek V4.1 Flash list
 * price, so the estimate stays in the right order of magnitude.
 */
export const FALLBACK_PRICING: Pricing = { promptPerToken: 0.000000051, completionPerToken: 0.000000567 };

/** Rough token count for text the provider client does not measure. */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4);
}

interface RawCatalogue {
  data?: { id?: unknown; pricing?: { prompt?: unknown; completion?: unknown } }[];
}

export function pricingFromCatalogue(payload: unknown, model: string): Pricing | null {
  const data = (payload as RawCatalogue | null)?.data;
  if (!Array.isArray(data)) return null;
  const entry = data.find((item) => item?.id === model);
  const prompt = Number(entry?.pricing?.prompt);
  const completion = Number(entry?.pricing?.completion);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt < 0 || completion < 0) return null;
  return { promptPerToken: prompt, completionPerToken: completion };
}

/** Public catalogue: no key needed, failures are non-fatal. */
export async function fetchPricing(http: HttpClient, models: readonly string[]): Promise<Record<string, Pricing>> {
  const result: Record<string, Pricing> = {};
  try {
    const response = await http.fetch(`${OPENROUTER_BASE_URL}/models`);
    if (!response.ok) return result;
    const payload: unknown = await response.json();
    for (const model of models) {
      const pricing = pricingFromCatalogue(payload, model);
      if (pricing) result[model] = pricing;
    }
  } catch {
    // Offline or blocked: the tracker falls back to FALLBACK_PRICING.
  }
  return result;
}

export type SpendKind = 'chat' | 'notes' | 'careers' | 'judge';

export interface SpendLine {
  model: string;
  kind: SpendKind;
  promptTokens: number;
  completionTokens: number;
  usd: number;
  /** False when the number is derived from a fallback price. */
  priced: boolean;
}

export class SpendTracker {
  readonly lines: SpendLine[] = [];
  constructor(
    private readonly pricing: Record<string, Pricing>,
    readonly capUsd: number,
  ) {}

  get totalUsd(): number {
    return this.lines.reduce((sum, line) => sum + line.usd, 0);
  }

  /** Adds a call. `costUsd` wins when the provider reported an exact cost. */
  add(input: {
    model: string;
    kind: SpendKind;
    promptChars?: number;
    completionChars?: number;
    promptTokens?: number;
    completionTokens?: number;
    costUsd?: number | null;
  }): SpendLine {
    const pricing = this.pricing[input.model] ?? FALLBACK_PRICING;
    const priced = this.pricing[input.model] !== undefined || input.costUsd != null;
    const promptTokens = input.promptTokens ?? estimateTokens(input.promptChars ?? 0);
    const completionTokens = input.completionTokens ?? estimateTokens(input.completionChars ?? 0);
    const usd =
      input.costUsd ??
      promptTokens * pricing.promptPerToken + completionTokens * pricing.completionPerToken;
    const line: SpendLine = { model: input.model, kind: input.kind, promptTokens, completionTokens, usd, priced };
    this.lines.push(line);
    return line;
  }

  exceeded(): boolean {
    return this.totalUsd >= this.capUsd;
  }
}

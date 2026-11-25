import type { CoreApi } from '@/core/contracts';
import type { TrackedUni } from '@/store/tracked';
import { factValue } from '@/ui/screens/finder/ResultRow';
import { parseDeadline } from './deadline';

export interface DeadlineFact {
  value: string;
  sourceUrl: string;
  quote: string;
}

export type RecheckResult =
  | { status: 'ok'; deadline: string | null; deadlineFact: DeadlineFact | null; checkedAt: string }
  | { status: 'error'; message: string };

/**
 * Re-check one tracked university: fetch its detail page fresh, then turn the next-deadline fact
 * into a new snapshot. Pure read — the caller applies the result with `useTracked.update`.
 */
export async function recheckTracked(uni: TrackedUni, core: CoreApi): Promise<RecheckResult> {
  try {
    const detail = await core.finder.detail(uni.rorId, uni.detailProgram ?? uni.programName, {
      refresh: true,
    });
    const value = factValue(detail.nextDeadline);
    return {
      status: 'ok',
      deadline: parseDeadline(value),
      deadlineFact: deadlineFactOf(value, detail.nextDeadline),
      checkedAt: detail.checkedAt,
    };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/** Same snapshot rule as UniDetail's addToList: only a sourced, quoted value becomes a fact. */
export function deadlineFactOf(
  value: string | null,
  fact: { sourceUrl: string | null; quote: string | null },
): DeadlineFact | null {
  return value && fact.sourceUrl && fact.quote ? { value, sourceUrl: fact.sourceUrl, quote: fact.quote } : null;
}

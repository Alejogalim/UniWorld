import type { CheckedFact, CoreApi, ProgrammeDetail } from '@/core/contracts';
import type { TrackedUni } from '@/store/tracked';
import { parseDeadline } from './deadline';

export interface DeadlineFact {
  value: string;
  sourceUrl: string;
  quote: string;
}

export type RecheckResult =
  | { status: 'ok'; deadline: string | null; deadlineFact: DeadlineFact | null; checkedAt: string }
  | { status: 'error'; message: string };

/** A checked deadline becomes a snapshot only with a source URL and a quote. */
export function deadlineFactOf(value: string | null, fact: { sourceUrl: string | null; quote: string | null }): DeadlineFact | null {
  return value && fact.sourceUrl && fact.quote ? { value, sourceUrl: fact.sourceUrl, quote: fact.quote } : null;
}

function verifiedText(date: CheckedFact<string>): DeadlineFact | null {
  if (date.status !== 'verified' || !date.value || !date.source) return null;
  return deadlineFactOf(date.value, { sourceUrl: date.source.url, quote: date.source.quote });
}

/** The next upcoming verified deadline, earliest first; null when none is dated and sourced. */
export function nextDeadlineOf(detail: ProgrammeDetail, today: Date = new Date()): DeadlineFact | null {
  const floor = today.toISOString().slice(0, 10);
  let best: { at: string; fact: DeadlineFact } | null = null;
  for (const entry of detail.deadlines) {
    const fact = verifiedText(entry.date);
    if (!fact) continue;
    const at = parseDeadline(fact.value);
    if (!at || at < floor) continue;
    if (!best || at < best.at) best = { at, fact };
  }
  return best?.fact ?? null;
}

/**
 * Re-check one saved programme: open its programme page fresh (all layers, no cache read) and
 * turn the next sourced deadline into a new snapshot. Pure read — the caller applies the result
 * with `useTracked.update`.
 */
export async function recheckTracked(
  uni: TrackedUni,
  core: CoreApi,
  today: Date = new Date(),
): Promise<RecheckResult> {
  if (!uni.row) {
    return {
      status: 'error',
      message: 'This entry was saved before programme rows existed. Open the programme from Atlas to refresh it.',
    };
  }
  try {
    const detail = await core.finder.programme(uni.row, () => undefined, { refresh: true });
    const fact = nextDeadlineOf(detail, today);
    return {
      status: 'ok',
      deadline: fact ? parseDeadline(fact.value) : null,
      deadlineFact: fact,
      checkedAt: detail.checkedAt,
    };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

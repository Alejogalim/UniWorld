/**
 * Runs the citation verifier against the offline ground truth (plan 41):
 * `bun scripts/eval/verify/run.ts` — no network, no AI calls.
 */
import { CitationIndex, validateFact, type FactKind } from '../../../src/core/grounding/citationValidator';
import { GROUND_TRUTH, type VerifyFixture } from './groundTruth';

export interface VerifyOutcome {
  id: string;
  kind: FactKind;
  pass: boolean;
  detail: string;
}

function outcomeFor(fixture: VerifyFixture): VerifyOutcome {
  const index = CitationIndex.fromHits([
    { url: fixture.sourceUrl, text: fixture.pageText, title: fixture.id },
  ]);
  const fact = validateFact(
    { value: fixture.claim.value, sourceUrl: fixture.sourceUrl, quote: fixture.claim.quote },
    index,
    {
      kind: fixture.kind,
      officialDomains: fixture.officialDomains,
      checkedAt: '2026-11-25',
    },
  );
  const kept = fact.value !== null && fact.sourceUrl !== null;
  const pass = kept === fixture.expectKeep;
  return {
    id: fixture.id,
    kind: fixture.kind,
    pass,
    detail: pass
      ? kept
        ? 'kept as expected'
        : 'nulled as expected'
      : `expected ${fixture.expectKeep ? 'keep' : 'null'}, got ${kept ? 'keep' : 'null'}`,
  };
}

export function runVerify(): { outcomes: VerifyOutcome[]; pass: number; fail: number } {
  const outcomes = GROUND_TRUTH.map(outcomeFor);
  const pass = outcomes.filter((outcome) => outcome.pass).length;
  return { outcomes, pass, fail: outcomes.length - pass };
}

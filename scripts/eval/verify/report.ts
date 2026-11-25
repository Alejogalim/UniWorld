/**
 * Prints a per-fact-kind pass table for the verify harness (plan 41).
 * Exit code 1 when any fixture fails, so it can gate later.
 */
import { runVerify } from './run';

const { outcomes, pass, fail } = runVerify();

const byKind = new Map<string, { pass: number; total: number }>();
for (const outcome of outcomes) {
  const entry = byKind.get(outcome.kind) ?? { pass: 0, total: 0 };
  entry.total++;
  if (outcome.pass) entry.pass++;
  byKind.set(outcome.kind, entry);
}

const pad = (text: string, width: number) => text.padEnd(width);
console.log('Citation verifier ground truth — offline replay');
for (const [kind, entry] of byKind) {
  console.log(
    `  ${pad(kind, 12)} ${entry.pass}/${entry.total} pass`,
  );
}
for (const outcome of outcomes) {
  if (!outcome.pass) console.log(`  FAIL ${outcome.id}: ${outcome.detail}`);
}
console.log(`Total: ${pass}/${outcomes.length} pass${fail > 0 ? `, ${fail} FAIL` : ''}`);
if (fail > 0) process.exit(1);

/**
 * Records the Bachelorsportal listing fixtures the Finder eval replays offline.
 *
 * One free public API request per country (the same POST the adapter sends), at most one every
 * two seconds, one page each. The payload is trimmed to the first `KEEP` results and to the
 * fields `mapBpRow` reads, so the committed fixtures stay small; `totalResultsCount` is left as
 * the API reported it, so the eval also sees an honest `truncated` flag.
 *
 * Run with `bun scripts/eval/record-bp-fixtures.ts` when the portal changes. The eval itself never
 * touches the network.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProgrammeQuery } from '../../src/core/contracts';
import { BP_SEARCH_URL, searchBody, type BpRow } from '../../src/core/sources/bachelorsportal';
import { SAMPLE_COUNTRIES, SAMPLE_FIELD } from './fixtures/bp/sample';
const KEEP = 12;
const PAUSE_MS = 2_000;
const OUT_DIR = join(import.meta.dir, 'fixtures', 'bp');

/** Only the fields `mapBpRow` (and the degree/duration parsers) read. */
function trimRow(row: BpRow): BpRow {
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    organisationName: row.organisationName,
    organisationId: row.organisationId,
    locations: row.locations,
    tuition: row.tuition,
    duration: row.duration,
    standardFacts: row.standardFacts,
    highlightedFacts: row.highlightedFacts,
    isFeatured: row.isFeatured,
  };
}

function queryFor(country: string): ProgrammeQuery {
  return {
    scope: { kind: 'countries', codes: [country] },
    fieldOfStudy: [SAMPLE_FIELD],
    degreeKeywords: [],
    freeOnly: false,
  };
}

async function record(country: string): Promise<void> {
  const response = await fetch(BP_SEARCH_URL, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: searchBody(queryFor(country), 0),
  });
  if (!response.ok) throw new Error(`${country}: Bachelorsportal answered ${response.status}`);
  const payload = (await response.json()) as {
    results?: BpRow[];
    totalResultsCount?: number;
  };
  const results = Array.isArray(payload.results) ? payload.results.slice(0, KEEP).map(trimRow) : [];
  if (results.length === 0) throw new Error(`${country}: no programmes in the recorded page`);
  const file = join(OUT_DIR, `${country.toLowerCase()}-cs.json`);
  await writeFile(
    file,
    `${JSON.stringify({ totalResultsCount: payload.totalResultsCount ?? results.length, results })}\n`,
  );
  console.log(`${country}: ${results.length} of ${payload.totalResultsCount ?? results.length} rows`);
}

await mkdir(OUT_DIR, { recursive: true });
for (const [index, country] of SAMPLE_COUNTRIES.entries()) {
  if (index > 0) {
    const pause = Promise.withResolvers<void>();
    setTimeout(pause.resolve, PAUSE_MS);
    await pause.promise;
  }
  await record(country);
}

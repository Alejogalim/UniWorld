/**
 * Live smoke for the programme detail page (plan 44, W3.B; plan 41, "still open: live check").
 * Not part of `bun test`.
 *
 *   bun scripts/detail-smoke.ts              # eight opens, live
 *   bun scripts/detail-smoke.ts --json       # machine-readable record
 *   bun scripts/detail-smoke.ts --limit 2 --debug
 *
 * The rows are the real listings the Finder would show — four DAAD programmes in Germany, one
 * Bachelorsportal programme in the Netherlands and one in Sweden, one Parcoursup formation and one
 * CRICOS course — so the DAAD/BP listing links, the registry, the crawler and the extraction all
 * run for real. Two German opens use an IB student whose subjects are unknown and two the same
 * student with six qualifying subjects, which is where the KMK verdict differs.
 *
 * Extraction runs on CommandCode (`extract` job, reasoning off). The paid search never runs here:
 * it needs an OpenRouter key and this smoke reads no OpenRouter key at all (see `ScriptSecrets`),
 * so an open that finds nothing official says so instead of buying a search.
 *
 * Hard cap: MAX_SPEND_USD per run, estimated from the tokens the provider reports.
 */
import path from 'node:path';
import type {
  CheckedFact,
  PersonalVerdict,
  Profile,
  ProgrammeDetail,
  ProgrammeQuery,
  ProgrammeRow,
  SourceAdapter,
  SourceId,
} from '../src/core/contracts';
import type { CachedPage, HttpClient, HttpRequestInit, PageCache, SecretStore } from '../src/core/ports';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { openBunRegistry } from '../src/core/adapters/bunRegistry';
import { StaticProfile, StaticSettings, consoleLogger, silentLogger } from '../src/core/adapters/env';
import { createProgrammeDetail, verifiedFactCount, type ProgrammeDetailCache } from '../src/core/detail/index';
import { RorStore } from '../src/core/grounding/rorStore';
import { createBachelorsportalAdapter } from '../src/core/sources/bachelorsportal';
import { createCricosAdapter } from '../src/core/sources/cricos';
import { createDaadAdapter } from '../src/core/sources/daad';
import { createParcoursupAdapter } from '../src/core/sources/parcoursup';
import { MemorySourceCache } from '../src/core/sources/cache';
import type { TokenUsage } from '../src/core/ai/types';
import { JOB_MODELS } from '../src/core/config';
import { commandCodePricing, UsageMeter } from './eval/budget';

const ROOT = path.join(import.meta.dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'registry.sqlite');

/** CommandCode reports tokens, not dollars: price the extraction model from its listed rates. */
const PRICING = commandCodePricing([JOB_MODELS.extract.model])[JOB_MODELS.extract.model];
const MAX_SPEND_USD = 0.3;

/**
 * Per-host gaps, the same ones `src-tauri/src/net.rs` applies. A Bun script bypasses the Rust
 * client, so without these it would page a source five times in a second and report timings the
 * app can never reach.
 */
const PACING_MS: Record<string, number> = {
  'omnisearch.bachelorsportal.com': 1_000,
  'www.bachelorsportal.com': 2_000,
  'data.education.gouv.fr': 250,
  'data.gov.au': 250,
  'www2.daad.de': 250,
};
const lastHitByHost = new Map<string, number>();

/** `deps.http` with the Rust pacing table, so timings and politeness match the app. */
class PacedHttp implements HttpClient {
  constructor(private readonly inner: HttpClient) {}

  async fetch(url: string, init?: HttpRequestInit) {
    let host: string;
    try {
      host = new URL(url).host.toLowerCase();
    } catch {
      return this.inner.fetch(url, init);
    }
    const gap = PACING_MS[host] ?? 0;
    const last = lastHitByHost.get(host);
    if (gap > 0 && last !== undefined) {
      const wait = last + gap - Date.now();
      if (wait > 0) await Bun.sleep(wait);
    }
    lastHitByHost.set(host, Date.now());
    return this.inner.fetch(url, init);
  }
}

/** CommandCode only: the smoke never reads an OpenRouter key (the plan's cost rule). */
class ScriptSecrets implements SecretStore {
  async get(provider: string): Promise<string | null> {
    if (provider === 'commandcode') return process.env.COMMANDCODE_API_KEY?.trim() || null;
    return null;
  }
}

const BASE: Profile = {
  name: 'Smoke',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
  nationalities: ['CO'],
  residence: 'CO',
  diploma: { kind: 'IB', country: 'CO', name: 'International Baccalaureate' },
  languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  intakeYear: 2027,
};

/** The dataless IB student: the KMK conditions cannot be checked without the six subjects. */
const IB_SUBJECTS_UNKNOWN: Profile = { ...BASE, grades: { ib: { predictedTotal: 34 } } };

/** Six readable subjects, mathematics at HL: the KMK conditions are met (direct access). */
const IB_SUBJECTS_KNOWN: Profile = {
  ...BASE,
  grades: {
    ib: {
      predictedTotal: 36,
      subjects: [
        { name: 'English A: Literature', level: 'HL', score: 6 },
        { name: 'Spanish B', level: 'HL', score: 6 },
        { name: 'Mathematics: Analysis and Approaches', level: 'HL', score: 6 },
        { name: 'Biology', level: 'HL', score: 6 },
        { name: 'History', level: 'HL', score: 6 },
        { name: 'Computer Science', level: 'SL', score: 6 },
      ],
    },
  },
};

interface OpenPlan {
  label: string;
  source: SourceId;
  country: string;
  field: string;
  profile: 'subjects-unknown' | 'subjects-known';
  /** Take the n-th distinct-university row of that country. */
  pick: number;
}

const PLAN: OpenPlan[] = [
  { label: 'DAAD 1', source: 'daad', country: 'DE', field: 'Computer Science', profile: 'subjects-unknown', pick: 0 },
  { label: 'DAAD 2', source: 'daad', country: 'DE', field: 'Computer Science', profile: 'subjects-unknown', pick: 1 },
  { label: 'DAAD 3', source: 'daad', country: 'DE', field: 'Computer Science', profile: 'subjects-known', pick: 2 },
  { label: 'DAAD 4', source: 'daad', country: 'DE', field: 'Computer Science', profile: 'subjects-known', pick: 3 },
  { label: 'BP NL', source: 'bachelorsportal', country: 'NL', field: 'Computer Science', profile: 'subjects-known', pick: 0 },
  { label: 'BP SE', source: 'bachelorsportal', country: 'SE', field: 'Computer Science', profile: 'subjects-known', pick: 0 },
  { label: 'Parcoursup FR', source: 'parcoursup', country: 'FR', field: 'Informatique', profile: 'subjects-known', pick: 0 },
  { label: 'CRICOS AU', source: 'cricos', country: 'AU', field: 'Information Technology', profile: 'subjects-known', pick: 0 },
];

interface FactCounts {
  verifiedOfficial: number;
  listing: number;
  conflicting: number;
  notPublished: number;
  total: number;
}

interface OpenResult {
  label: string;
  country: string;
  source: SourceId;
  programme: string;
  university: string;
  profile: string;
  officialLinkFound: boolean;
  programmePageLink: boolean;
  officialUrl: string | null;
  facts: FactCounts;
  verifiedOrConflicting: number;
  ib: { recognition: string | null; needs: string[]; subjects: string | null; text: string | null };
  rulesMs: number | null;
  portalMs: number | null;
  firstFactMs: number | null;
  totalMs: number;
  pages: number;
  searches: number;
  aiCalls: number;
  promptTokens: number;
  completionTokens: number;
  estUsd: number;
  error: string | null;
}

function args(argv: string[]) {
  const limitAt = argv.indexOf('--limit');
  const limit = limitAt >= 0 ? Math.max(1, Number(argv[limitAt + 1]) || PLAN.length) : PLAN.length;
  const onlyAt = argv.indexOf('--label');
  const only = onlyAt >= 0 ? (argv[onlyAt + 1] ?? '').toLowerCase() : null;
  return { limit, only, json: argv.includes('--json'), debug: argv.includes('--debug') };
}

function queryFor(plan: OpenPlan): ProgrammeQuery {
  return {
    scope: { kind: 'countries', codes: [plan.country] },
    fieldOfStudy: [plan.field],
    degreeKeywords: [],
    freeOnly: false,
  };
}

function adapterFor(source: SourceId): SourceAdapter {
  const cache = new MemorySourceCache();
  switch (source) {
    case 'daad':
      return createDaadAdapter({ cache });
    case 'bachelorsportal':
      return createBachelorsportalAdapter({ cache });
    case 'parcoursup':
      return createParcoursupAdapter({ cache });
    case 'cricos':
      return createCricosAdapter({ cache });
    default:
      throw new Error(`${source} is not a listing source of this smoke`);
  }
}

/** The listing rows this smoke opens, fetched from the sources themselves. */
async function rowsFor(plan: OpenPlan, http: HttpClient): Promise<ProgrammeRow[]> {
  const adapter = adapterFor(plan.source);
  const port = {
    http: async (url: string, init?: HttpRequestInit) => {
      const response = await http.fetch(url, init);
      return { status: response.status, url: response.url ?? url, text: await response.text() };
    },
    webview: async () => {
      throw new Error('no webview in the CLI');
    },
  };
  const listed = await adapter.list(queryFor(plan), port, {});
  const seen = new Set<string>();
  const distinct: ProgrammeRow[] = [];
  for (const row of listed.rows) {
    if (seen.has(row.university.name)) continue;
    seen.add(row.university.name);
    distinct.push(row);
  }
  const row = distinct[plan.pick];
  if (!row) {
    throw new Error(`${plan.source} ${plan.country} listed ${listed.rows.length} rows, no #${plan.pick + 1}`);
  }
  return [row];
}

function factCounts(detail: ProgrammeDetail): FactCounts {
  const facts: CheckedFact<unknown>[] = [
    detail.overview,
    detail.durationMonths,
    detail.languages,
    detail.startDates,
    detail.route,
    detail.scholarships,
    detail.applyUrl,
    ...detail.fees.map((entry) => entry.fee),
    ...detail.deadlines.map((entry) => entry.date),
    ...detail.requirements.map((entry) => entry.text),
    ...detail.languageTests.map((entry) => entry.min),
  ];
  const counts: FactCounts = { verifiedOfficial: 0, listing: 0, conflicting: 0, notPublished: 0, total: facts.length };
  for (const fact of facts) {
    if (fact.status === 'not_published') counts.notPublished += 1;
    else if (fact.status === 'conflicting') counts.conflicting += 1;
    else if (fact.status === 'verified') {
      if (fact.source?.kind === 'official') counts.verifiedOfficial += 1;
      else counts.listing += 1;
    }
  }
  return counts;
}

function ibVerdict(verdicts: PersonalVerdict[]): OpenResult['ib'] {
  const recognition = verdicts.find((entry) => entry.item === 'recognition');
  const subjects = verdicts.find((entry) => entry.item === 'subjects');
  return {
    recognition: recognition?.verdict ?? null,
    needs: recognition?.needs ?? [],
    subjects: subjects?.verdict ?? null,
    text: recognition?.text ?? null,
  };
}

/** Nearest-rank percentile over the measured opens. */
function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return Math.round(sorted[rank - 1]!);
}

function usdOf(usage: { promptTokens: number; completionTokens: number }): number {
  return (
    usage.promptTokens * PRICING.promptPerToken + usage.completionTokens * PRICING.completionPerToken
  );
}

/** An official URL below the site root: the page a student can read the programme on. */
function isProgrammePageUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.replace(/\/+$/, '').length > 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const options = args(process.argv.slice(2));
  // Last-resort watchdog: a stuck socket must not keep the smoke alive forever.
  const watchdog = setTimeout(() => {
    console.error('detail-smoke watchdog: exiting');
    process.exit(3);
  }, 1_200_000);

  const http = new PacedHttp(new FetchHttpClient());
  const ror = new RorStore(openBunRegistry(DB_PATH));
  const secrets = new ScriptSecrets();

  if (!(await secrets.get('commandcode'))) {
    console.log('detail-smoke skipped: no COMMANDCODE_API_KEY in the environment.');
    return;
  }

  // The app keeps pages for a week; the smoke keeps them for the run so discovery does not fetch
  // the same homepage twice.
  const pages = new Map<string, CachedPage>();
  const pageCache: PageCache = {
    async get(url) {
      return pages.get(url) ?? null;
    },
    async put(url, page) {
      pages.set(url, page);
    },
  };

  const deps = {
    http,
    secrets,
    settings: new StaticSettings(),
    profile: new StaticProfile(null),
    pages: pageCache,
    logger: options.debug ? consoleLogger : silentLogger,
  };

  // Cold runs only: this smoke measures the first open.
  const cache: ProgrammeDetailCache = {
    async get() {
      return null;
    },
    async put() {},
  };

  const meter = new UsageMeter();
  // One engine, one current student: the plan pairs each open with the profile whose IB verdict it
  // is meant to exercise (subjects unknown vs six qualifying subjects).
  let currentProfile: Profile = IB_SUBJECTS_UNKNOWN;
  const api = createProgrammeDetail({
    deps,
    ror,
    cache,
    profile: async () => currentProfile,
    fetchPort: {
      http: async (url, init) => {
        const response = await http.fetch(url, init);
        return { status: response.status, url: response.url ?? url, text: await response.text() };
      },
      webview: async () => {
        throw new Error('No webview in the CLI');
      },
    },
    onUsage: (usage: TokenUsage) => meter.add(usage),
  });

  const results: OpenResult[] = [];
  let spent = 0;
  const selected = PLAN.filter((plan) => !options.only || plan.label.toLowerCase().includes(options.only)).slice(
    0,
    options.limit,
  );

  for (const plan of selected) {
    const profile = plan.profile === 'subjects-unknown' ? IB_SUBJECTS_UNKNOWN : IB_SUBJECTS_KNOWN;
    currentProfile = profile;
    let row: ProgrammeRow;
    try {
      [row] = await rowsFor(plan, http);
    } catch (error) {
      results.push({
        label: plan.label,
        country: plan.country,
        source: plan.source,
        programme: '(listing failed)',
        university: '',
        profile: plan.profile,
        officialLinkFound: false,
        programmePageLink: false,
        officialUrl: null,
        facts: { verifiedOfficial: 0, listing: 0, conflicting: 0, notPublished: 0, total: 0 },
        verifiedOrConflicting: 0,
        ib: { recognition: null, needs: [], subjects: null, text: null },
        rulesMs: null,
        portalMs: null,
        firstFactMs: null,
        totalMs: 0,
        pages: 0,
        searches: 0,
        aiCalls: 0,
        promptTokens: 0,
        completionTokens: 0,
        estUsd: 0,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (options.debug) {
      console.error(`\n[smoke] ${plan.label} ${row.countryCode} ${row.title} — ${row.university.name}`);
      console.error(`[smoke] ${row.sourceUrl}`);
    }

    const started = Date.now();
    let rulesMs: number | null = null;
    let portalMs: number | null = null;
    let firstFactMs: number | null = null;
    let verdicts: PersonalVerdict[] = [];
    let usage = { pages: 0, searches: 0, aiCalls: 0, ms: 0 };
    let detail: ProgrammeDetail | null = null;
    let error: string | null = null;
    meter.reset();
    const controller = new AbortController();
    const stop = setTimeout(() => controller.abort(new Error('Smoke timeout')), 120_000);
    try {
      detail = await api.programme(
        row,
        (event) => {
          if (event.type === 'rules' && rulesMs === null) rulesMs = Date.now() - started;
          if (event.type === 'portal' && portalMs === null) portalMs = Date.now() - started;
          if (event.type === 'facts' && firstFactMs === null) firstFactMs = Date.now() - started;
          if (event.type === 'verdicts') verdicts = event.verdicts;
          if (event.type === 'done') usage = event.usage ?? usage;
        },
        { signal: controller.signal },
      );
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      clearTimeout(stop);
    }

    const tokens = { promptTokens: meter.promptTokens, completionTokens: meter.completionTokens };
    const estUsd = usdOf(tokens);
    spent += estUsd;
    results.push({
      label: plan.label,
      country: row.countryCode,
      source: row.source,
      programme: row.title,
      university: row.university.name,
      profile: plan.profile,
      // No hits means the extraction never ran: nothing official was found for this programme.
      officialLinkFound: usage.pages > 0,
      programmePageLink: isProgrammePageUrl(detail?.officialUrl ?? null),
      officialUrl: detail?.officialUrl ?? null,
      facts: detail
        ? factCounts(detail)
        : { verifiedOfficial: 0, listing: 0, conflicting: 0, notPublished: 0, total: 0 },
      verifiedOrConflicting: detail ? verifiedFactCount(detail) : 0,
      ib: ibVerdict(verdicts),
      rulesMs,
      portalMs,
      firstFactMs,
      totalMs: usage.ms || Date.now() - started,
      pages: usage.pages,
      searches: usage.searches,
      aiCalls: usage.aiCalls,
      promptTokens: tokens.promptTokens,
      completionTokens: tokens.completionTokens,
      estUsd,
      error,
    });
    if (spent > MAX_SPEND_USD) {
      console.error(`Stopping: estimated spend passed $${MAX_SPEND_USD.toFixed(2)}.`);
      break;
    }
  }

  clearTimeout(watchdog);

  const summary = {
    provider: 'commandcode',
    startedAt: new Date().toISOString(),
    opens: results.length,
    firstFactP50Ms: percentile(
      results.map((entry) => entry.firstFactMs).filter((value): value is number => value !== null),
      50,
    ),
    firstFactP95Ms: percentile(
      results.map((entry) => entry.firstFactMs).filter((value): value is number => value !== null),
      95,
    ),
    totalP50Ms: percentile(results.map((entry) => entry.totalMs), 50),
    officialLinkFound: results.filter((entry) => entry.officialLinkFound).length,
    programmePageLink: results.filter((entry) => entry.programmePageLink).length,
    withThreeVerified: results.filter((entry) => entry.verifiedOrConflicting >= 3).length,
    paidSearches: results.reduce((sum, entry) => sum + entry.searches, 0),
    usdTotal: Number(spent.toFixed(5)),
    usdPerOpen: results.length > 0 ? Number((spent / results.length).toFixed(5)) : 0,
    pricing: { promptPerToken: PRICING.promptPerToken, completionPerToken: PRICING.completionPerToken },
  };

  if (options.json) {
    console.log(JSON.stringify({ summary, results }, null, 2));
    return;
  }

  console.log('Programme detail live smoke (cold cache, CommandCode extract)\n');
  for (const line of results) {
    console.log(
      [
        `${line.label} · ${line.country} ${line.programme} — ${line.university}`,
        `  profile ${line.profile} · rules ${line.rulesMs ?? '—'} ms · portal ${
          line.portalMs === null ? 'n/a' : `${line.portalMs} ms`
        }`,
        `  official link ${line.officialLinkFound ? line.officialUrl ?? 'yes' : 'NOT FOUND'}${
          line.officialLinkFound && !line.programmePageLink ? ' (site root, not the programme page)' : ''
        } · pages ${line.pages}`,
        `  facts ✓${line.facts.verifiedOfficial} official · ${line.facts.listing} listing · ${line.facts.conflicting} conflicting · ${line.facts.notPublished} not published`,
        `  IB ${line.ib.recognition ?? '—'}${line.ib.needs.length ? ` (asks ${line.ib.needs.join(', ')})` : ''}${
          line.ib.subjects ? ` · subjects ${line.ib.subjects}` : ''
        }`,
        `  first fact ${line.firstFactMs ?? '—'} ms · total ${line.totalMs} ms · searches ${line.searches} · AI calls ${line.aiCalls}`,
        `  ${line.promptTokens}+${line.completionTokens} tokens · ~$${line.estUsd.toFixed(5)}`,
        line.error ? `  failed: ${line.error}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  console.log(
    `\nfirst fact p50 ${summary.firstFactP50Ms ?? '—'} ms · p95 ${summary.firstFactP95Ms ?? '—'} ms · ` +
      `official link found ${summary.officialLinkFound}/${summary.opens} · ≥3 facts ${summary.withThreeVerified}/${summary.opens}`,
  );
  console.log(
    `paid searches ${summary.paidSearches} · estimated spend $${summary.usdTotal} ` +
      `($${summary.usdPerOpen}/open, cap $${MAX_SPEND_USD.toFixed(2)})`,
  );
}

void main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

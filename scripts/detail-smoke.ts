/**
 * Live smoke for the programme detail page (plan 44, W3.B). Not part of `bun test`.
 *
 *   bun scripts/detail-smoke.ts
 *   bun scripts/detail-smoke.ts --limit 3 --json
 *
 * Six real programmes (DE, NL, UK, FR, AU, US), real registry, real crawler,
 * real extraction. Keys: OPENROUTER_API_KEY / COMMANDCODE_API_KEY from the
 * shell, otherwise the app keychain entry (read through `secret-tool`, never
 * printed). Hard cap: $0.05 estimated for the whole run (`--country` picks one).
 */
import path from 'node:path';
import type { Profile, ProgrammeRow, Provider } from '../src/core/contracts';
import type { CachedPage, PageCache, SecretStore } from '../src/core/ports';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { openBunRegistry } from '../src/core/adapters/bunRegistry';
import { StaticProfile, StaticSettings, silentLogger } from '../src/core/adapters/env';
import { consoleLogger } from '../src/core/adapters/env';
import { createProgrammeDetail, verifiedFactCount, type ProgrammeDetailCache } from '../src/core/detail/index';
import { RorStore } from '../src/core/grounding/rorStore';
import { readKeychainKey } from './eval/keys';

const ROOT = path.join(import.meta.dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'registry.sqlite');

/** Estimated unit costs; the point is a ceiling, not an invoice. */
const COST_PER_EXTRACTION = 0.0015;
const COST_PER_SEARCH = 0.007;
const MAX_SPEND_USD = 0.05;

class ScriptSecrets implements SecretStore {
  async get(provider: Provider): Promise<string | null> {
    const env =
      provider === 'openrouter'
        ? process.env.OPENROUTER_API_KEY
        : provider === 'opencode'
          ? process.env.OPENCODE_API_KEY
          : process.env.COMMANDCODE_API_KEY;
    if (env?.trim()) return env.trim();
    return readKeychainKey(provider) || null;
  }
}

const IB_STUDENT: Profile = {
  name: 'Smoke',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
  nationalities: ['CO'],
  residence: 'CO',
  diploma: { kind: 'IB', country: 'CO', name: 'International Baccalaureate' },
  grades: {
    ib: {
      predictedTotal: 38,
      subjects: [
        { name: 'Mathematics', level: 'HL', score: 6 },
        { name: 'Computer Science', level: 'HL', score: 6 },
      ],
    },
  },
  languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  intakeYear: 2027,
};

const now = '2026-11-30T10:00:00.000Z';

const ROWS: ProgrammeRow[] = [
  {
    source: 'bachelorsportal',
    sourceKey: 'tum-informatics',
    sourceUrl: 'https://www.bachelorsportal.com/studies/287536/informatics.html',
    title: 'Informatics',
    degree: 'B.Sc.',
    university: { name: 'Technical University of Munich', website: 'https://www.tum.de' },
    countryCode: 'DE',
    city: 'Munich',
    fields: ['Computer Science'],
    durationMonths: 36,
    languages: ['en', 'de'],
    fetchedAt: now,
  },
  {
    source: 'bachelorsportal',
    sourceKey: 'uva-computer-science',
    sourceUrl: 'https://www.bachelorsportal.com/studies/146432/computer-science.html',
    title: 'Computer Science',
    degree: 'B.Sc.',
    university: { name: 'University of Amsterdam', website: 'https://www.uva.nl' },
    countryCode: 'NL',
    city: 'Amsterdam',
    fields: ['Computer Science'],
    durationMonths: 36,
    languages: ['en'],
    fetchedAt: now,
  },
  {
    source: 'discoveruni',
    sourceKey: 'manchester-computer-science',
    sourceUrl: 'https://discoveruni.gov.uk/course-details/10007794/',
    title: 'Computer Science',
    degree: 'B.Sc.',
    university: { name: 'The University of Manchester', website: 'https://www.manchester.ac.uk' },
    countryCode: 'GB',
    city: 'Manchester',
    fields: ['Computer Science'],
    durationMonths: 36,
    languages: ['en'],
    fetchedAt: now,
  },
  {
    source: 'parcoursup',
    sourceKey: 'nantes-licence-informatique',
    sourceUrl: 'https://www.parcoursup.fr/index.php?desc=formation&cod_aff_form=12345',
    title: 'Licence Informatique',
    university: { name: 'Nantes Université', website: 'https://www.univ-nantes.fr' },
    countryCode: 'FR',
    city: 'Nantes',
    fields: ['Informatique'],
    languages: ['fr'],
    fetchedAt: now,
  },
  {
    source: 'cricos',
    sourceKey: 'unimelb-bachelor-of-information-technology',
    sourceUrl: 'https://cricos.education.gov.au/Course/CourseDetails.aspx?CourseId=098765',
    title: 'Bachelor of Information Technology',
    university: { name: 'The University of Melbourne', website: 'https://www.unimelb.edu.au' },
    countryCode: 'AU',
    city: 'Melbourne',
    fields: ['Information Technology'],
    durationMonths: 36,
    languages: ['en'],
    fetchedAt: now,
  },
  {
    source: 'scorecard',
    sourceKey: 'umich-computer-science',
    sourceUrl: 'https://collegescorecard.ed.gov/school/?170976',
    title: 'Computer Science',
    university: { name: 'University of Michigan-Ann Arbor', website: 'https://umich.edu' },
    countryCode: 'US',
    city: 'Ann Arbor',
    fields: ['Computer Science'],
    durationMonths: 48,
    languages: ['en'],
    fetchedAt: now,
  },
];

interface ResultLine {
  programme: string;
  country: string;
  rulesMs: number;
  portalMs: number | null;
  verifiedFacts: number;
  factsMs: number;
  totalMs: number;
  pages: number;
  searches: number;
  aiCalls: number;
  estUsd: number;
  outcome: string;
}

function args(argv: string[]) {
  const limitAt = argv.indexOf('--limit');
  const limit = limitAt >= 0 ? Math.max(1, Number(argv[limitAt + 1]) || ROWS.length) : ROWS.length;
  const countryAt = argv.indexOf('--country');
  const country = countryAt >= 0 ? (argv[countryAt + 1] ?? '').toUpperCase() : null;
  return { limit, country, json: argv.includes('--json'), debug: argv.includes('--debug') };
}

async function main(): Promise<void> {
  const options = args(process.argv.slice(2));
  // Last-resort watchdog: a stuck socket must not keep the smoke alive forever.
  const watchdog = setTimeout(() => {
    console.error('detail-smoke watchdog: exiting');
    process.exit(3);
  }, 240_000);
  const secrets = new ScriptSecrets();
  const http = new FetchHttpClient();
  const ror = new RorStore(openBunRegistry(DB_PATH));

  // The app keeps pages for a week; the smoke keeps them for the run so the two
  // crawler passes do not fetch the homepage twice.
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
    profile: new StaticProfile(IB_STUDENT),
    pages: pageCache,
    logger: options.debug ? consoleLogger : silentLogger,
  };

  const hasCommandcode = Boolean(await secrets.get('commandcode'));
  const hasOpenrouter = Boolean(await secrets.get('openrouter'));
  if (!hasCommandcode && !hasOpenrouter) {
    console.log('detail-smoke skipped: no COMMANDCODE_API_KEY or OPENROUTER_API_KEY in the environment or the app keychain.');
    return;
  }

  // Cold runs only: this smoke measures the first open.
  const cache: ProgrammeDetailCache = {
    async get() {
      return null;
    },
    async put() {},
  };

  const api = createProgrammeDetail({
    deps,
    ror,
    cache,
    profile: async () => IB_STUDENT,
    fetchPort: {
      http: async (url, init) => {
        const response = await http.fetch(url, init);
        return { status: response.status, url: response.url ?? url, text: await response.text() };
      },
      webview: async () => {
        throw new Error('No webview in the CLI');
      },
    },
  });

  const results: ResultLine[] = [];
  let spent = 0;

  const selected = options.country
    ? ROWS.filter((row) => row.countryCode === options.country)
    : ROWS;
  for (const row of selected.slice(0, options.limit)) {
    if (spent + COST_PER_EXTRACTION + COST_PER_SEARCH > MAX_SPEND_USD) {
      console.log(`Stopping: estimated spend would pass $${MAX_SPEND_USD.toFixed(2)}.`);
      break;
    }
    if (options.debug) console.error(`\n[smoke] ${row.countryCode} ${row.title} — ${row.university.name}`);
    const started = Date.now();
    let rulesMs: number | null = null;
    let portalMs: number | null = null;
    let factsMs: number | null = null;
    let outcome = 'done';
    let usage = { pages: 0, searches: 0, aiCalls: 0, ms: 0 };
    let verified = 0;
    const controller = new AbortController();
    const stopTimer = setTimeout(() => controller.abort(new Error('Smoke timeout')), 45_000);
    try {
      const detail = await api.programme(row, (event) => {
        if (event.type === 'rules' && rulesMs === null) rulesMs = Date.now() - started;
        if (event.type === 'portal' && portalMs === null) portalMs = Date.now() - started;
        if (event.type === 'facts' && factsMs === null) factsMs = Date.now() - started;
        if (event.type === 'done') {
          usage = event.usage ?? usage;
          verified = verifiedFactCount(event.detail);
        }
      }, { signal: controller.signal });
      if (verified === 0) verified = verifiedFactCount(detail);
    } catch (error) {
      outcome = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(stopTimer);
    }
    const estUsd = usage.aiCalls * COST_PER_EXTRACTION + usage.searches * COST_PER_SEARCH;
    spent += estUsd;
    results.push({
      programme: `${row.title} — ${row.university.name}`,
      country: row.countryCode,
      rulesMs: rulesMs ?? -1,
      portalMs,
      verifiedFacts: verified,
      factsMs: factsMs ?? -1,
      totalMs: usage.ms || Date.now() - started,
      pages: usage.pages,
      searches: usage.searches,
      aiCalls: usage.aiCalls,
      estUsd,
      outcome,
    });
  }

  clearTimeout(watchdog);
  if (options.json) {
    console.log(JSON.stringify({ results, spentUsd: spent }, null, 2));
    return;
  }

  console.log('Programme detail live smoke (cold cache)\n');
  for (const line of results) {
    console.log(
      [
        `${line.country} ${line.programme}`,
        `  rules ${line.rulesMs} ms · portal ${line.portalMs === null ? 'n/a' : `${line.portalMs} ms`}`,
        `  ${line.verifiedFacts} verified · first facts ${line.factsMs} ms · total ${line.totalMs} ms`,
        `  pages ${line.pages} · searches ${line.searches} · AI calls ${line.aiCalls} · ~$${line.estUsd.toFixed(4)}`,
        line.outcome === 'done' ? '' : `  failed: ${line.outcome}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  const searched = results.filter((line) => line.searches > 0).length;
  console.log(`\nPaid searches used: ${searched}/${results.length} (sitemap/source first)`);
  console.log(`Estimated spend: $${spent.toFixed(4)} (cap $${MAX_SPEND_USD.toFixed(2)})`);
}

void main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

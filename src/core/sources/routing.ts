/**
 * Country → source routing and result merging (plan W2.B2).
 *
 * The Finder asks one country at a time. For the four countries where a national register exists
 * and beats the portal, that register is asked first and Bachelorsportal second:
 *
 * | Country | Priority                                                     |
 * | ------- | ------------------------------------------------------------ |
 * | FR      | Parcoursup → Bachelorsportal                                  |
 * | AU      | CRICOS → Bachelorsportal                                      |
 * | FI      | Studyinfo → Bachelorsportal                                   |
 * | DE      | DAAD → Bachelorsportal                                        |
 * | US      | College Scorecard → Bachelorsportal                           |
 * | GB      | Bachelorsportal → Discover Uni (verification, no tuition)     |
 * | other   | Bachelorsportal                                               |
 *
 * GB is inverted on purpose: Discover Uni has no fees and its detail endpoint costs ~1 s per 20
 * courses, so BP (which has tuition, language and attendance) must supply the first rows; Discover
 * Uni then verifies and fills. The U.S. register leads in the same way France, Australia, Finland
 * and Germany do, but needs an api.data.gov key: without one it errors and the route still answers
 * from BP (see `scorecard.ts`).
 *
 * `mergeListings` joins the per-source lists without inventing facts: the higher-priority row is
 * kept verbatim and the other source's URL is kept as an extra link, so a student can still open
 * the portal page. Rows are matched on country + institution + title (normalised), which is the
 * only identity two registers share — neither publishes the other's ids.
 */
import type { ProgrammeRow, SourceAdapter, SourceId } from '../contracts';
import type { SecretStore } from '../ports';
import { bachelorsportal } from './bachelorsportal';
import { sqliteSourceCache } from './cache';
import { cricos } from './cricos';
import { daad } from './daad';
import { discoveruni } from './discoveruni';
import { normalizeName } from './disciplines';
import { parcoursup } from './parcoursup';
import {
  SCORECARD_KEY_ACCOUNT,
  createScorecardAdapter,
  scorecard,
  scorecardKeyFromEnv,
} from './scorecard';
import { studyinfo } from './studyinfo';

export const COUNTRY_ROUTES: Record<string, SourceId[]> = {
  FR: ['parcoursup', 'bachelorsportal'],
  AU: ['cricos', 'bachelorsportal'],
  FI: ['studyinfo', 'bachelorsportal'],
  DE: ['daad', 'bachelorsportal'],
  US: ['scorecard', 'bachelorsportal'],
  GB: ['bachelorsportal', 'discoveruni'],
};

/** Only the listing adapters are routed; every one of them answers with programme rows. */
const ADAPTERS: Partial<Record<SourceId, SourceAdapter>> = {
  bachelorsportal,
  parcoursup,
  cricos,
  studyinfo,
  daad,
  discoveruni,
  scorecard,
};

export interface RouteOptions {
  /** The app's keychain (AI providers plus data-source accounts); scripts omit it. */
  secrets?: SecretStore;
}

/**
 * The scorecard adapter for the app: the keychain account from Settings → Data sources first, the
 * environment second (scripts). A keychain that refuses falls back too, and a missing key still
 * throws `ScorecardKeyError`, so the U.S. route keeps answering from Bachelorsportal.
 */
function scorecardWithSecrets(secrets: SecretStore): SourceAdapter {
  return createScorecardAdapter({
    cache: sqliteSourceCache,
    apiKey: async () => {
      try {
        const stored = await secrets.getAccount?.(SCORECARD_KEY_ACCOUNT);
        if (stored?.trim()) return stored;
      } catch {
        // A locked or unavailable keychain must not cost the search its fallback.
      }
      return scorecardKeyFromEnv();
    },
  });
}

/** Adapters for one country in priority order; unknown countries fall back to Bachelorsportal. */
export function sourcesFor(countryCode: string, options: RouteOptions = {}): SourceAdapter[] {
  const route = COUNTRY_ROUTES[countryCode.trim().toUpperCase()] ?? ['bachelorsportal'];
  return route.map((id) => {
    if (id === 'scorecard' && options.secrets) return scorecardWithSecrets(options.secrets);
    return ADAPTERS[id] ?? bachelorsportal;
  });
}

// ---------------------------------------------------------------- merging

export interface MergeInput {
  source: SourceId;
  rows: ProgrammeRow[];
  total?: number;
  truncated?: boolean;
}

export interface MergedRow {
  /** The highest-priority row for this programme, kept verbatim. */
  row: ProgrammeRow;
  /** Every source that reported the same programme, highest priority first. */
  sources: SourceId[];
  /** The other sources' URLs for the same programme (the kept row's own URL is not repeated). */
  links: Array<{ source: SourceId; url: string }>;
}

export interface MergedListings {
  rows: MergedRow[];
  /** Sum of the sources' own totals; a programme two sources report counts twice. */
  total: number;
  /** True when any source was truncated. */
  truncated: boolean;
  /** Per-source counts as reported, so the UI can say which register stopped early. */
  perSource: Array<{ source: SourceId; total: number; truncated: boolean }>;
}

/** Identity two registers share: country + institution name + programme title. */
export function programmeKey(row: ProgrammeRow): string {
  return [row.countryCode.toUpperCase(), normalizeName(row.university.name), normalizeName(row.title)].join(
    '|',
  );
}

export function mergeListings(lists: MergeInput[]): MergedListings {
  const byKey = new Map<string, MergedRow>();
  const order: string[] = [];
  const perSource: MergedListings['perSource'] = [];
  let total = 0;
  let truncated = false;

  for (const list of lists) {
    const listTotal = list.total ?? list.rows.length;
    total += listTotal;
    truncated = truncated || list.truncated === true;
    perSource.push({ source: list.source, total: listTotal, truncated: list.truncated === true });

    for (const row of list.rows) {
      const key = programmeKey(row);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, { row, sources: [row.source], links: [] });
        order.push(key);
        continue;
      }
      if (!existing.sources.includes(row.source)) existing.sources.push(row.source);
      if (row.sourceUrl !== existing.row.sourceUrl && !existing.links.some((l) => l.url === row.sourceUrl)) {
        existing.links.push({ source: row.source, url: row.sourceUrl });
      }
    }
  }

  return { rows: order.map((key) => byKey.get(key) as MergedRow), total, truncated, perSource };
}

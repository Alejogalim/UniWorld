/**
 * Finding the official pages for one programme without paid search (plan 44,
 * layer 3): the university registry gives the official domains, the crawler
 * walks the site's programme / admissions / fees paths, and one web search is
 * allowed only when the site yields no programme page.
 */
import type { ProgrammeRow } from '../contracts';
import { fetchUniversityPages, htmlToText, programKeywords } from '../finder/webFetch';
import type { SearchHit } from '../ai/types';
import type { UniversityRecord } from '../grounding/types';
import type { RorStore } from '../grounding/rorStore';
import type { CoreDeps } from '../ports';
import { domainCandidates, hostOf, normalizeText, normalizeUrl, registrableDomain } from '../normalize';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

const ADMIN_KEYWORDS = [
  'tuition',
  'tuition fees',
  'fees',
  'cost',
  'admissions',
  'admission requirements',
  'entry requirements',
  'deadlines',
  'application',
  'scholarships',
  'international students',
  'language requirements',
];

/** Portal hosts are never official university pages. */
const PORTAL_HOSTS = [
  'bachelorsportal.com',
  'mastersportal.com',
  'phdportal.com',
  'educations.com',
  'daad.de',
  'parcoursup.fr',
  'cricos.education.gov.au',
];

export interface UniversityLookup {
  match(row: ProgrammeRow): Promise<UniversityRecord | null>;
}

export function createRorLookup(ror: RorStore): UniversityLookup {
  return {
    async match(row) {
      if (row.university.rorId) {
        const byId = await ror.byRorId(row.university.rorId);
        if (byId) return byId;
      }
      const matched = await ror.match({
        name: row.university.name,
        country: row.countryCode,
        sourceUrls: [row.university.sourceUrl, row.university.website].filter(
          (url): url is string => Boolean(url),
        ),
      });
      return matched?.record ?? null;
    },
  };
}

function isPortalHost(host: string): boolean {
  return PORTAL_HOSTS.some((portal) => host === portal || host.endsWith(`.${portal}`));
}

/**
 * Bare official hosts for `allowedDomains` and the official-source check.
 * ROR records sometimes list every institution in a city, so only the hosts
 * that share the university's own registrable domain count: TUM's pages are
 * tum.de, never lmu.de.
 */
export function officialDomainsFor(record: UniversityRecord | null, row: ProgrammeRow): string[] {
  const website = record?.website ?? row.university.website ?? null;
  const websiteHost = website ? hostOf(website) : null;
  const primary = websiteHost
    ? registrableDomain(websiteHost)
    : record?.domains[0]
      ? registrableDomain(record.domains[0])
      : null;
  const hosts = new Set<string>();
  const add = (host: string | null) => {
    if (!host || isPortalHost(host)) return;
    const registrable = registrableDomain(host);
    if (primary && registrable !== primary) return;
    hosts.add(registrable);
  };
  for (const domain of record?.domains ?? []) add(hostOf(`https://${domain}`) ?? domain);
  if (websiteHost) add(websiteHost);
  if (row.university.website) add(hostOf(row.university.website));
  return [...hosts];
}

export interface PageDiscovery {
  hits: SearchHit[];
  officialDomains: string[];
  /** The programme page when one was found, else the university's official site. */
  officialUrl: string | null;
  university: UniversityRecord | null;
  searches: number;
  /** True when one of the fetched pages is about this programme rather than admissions in general. */
  programmePageFound: boolean;
}

export interface DiscoveryOptions {
  deps: CoreDeps;
  lookup: UniversityLookup;
  /** Injected in tests: returns the pages for one university. */
  fetchPages?: (row: ProgrammeRow, university: UniversityRecord | null, signal?: AbortSignal) => Promise<SearchHit[]>;
  /** Injected in tests: the single paid search fallback. */
  search?: (query: string, domains: string[], signal?: AbortSignal) => Promise<SearchHit[]>;
  maxPages?: number;
  deadline?: number;
  signal?: AbortSignal;
}

function pageMentionsProgramme(hit: SearchHit, keywords: string[]): boolean {
  if (keywords.length === 0) return false;
  const haystack = normalizeText(`${hit.url} ${hit.title} ${hit.text.slice(0, 4_000)}`);
  return keywords.some((keyword) => haystack.includes(normalizeText(keyword)));
}

function looksLikeProgrammePath(url: string): boolean {
  return !/\/(admissions?|fees?|tuition|scholarships?|financial-aid|apply|application)(\/|$)/i.test(
    new URL(url).pathname,
  );
}

/**
 * A search hit carries highlights, not the page. Fetch the page itself so the
 * extraction and the quote check see the full published text.
 */
async function hydrateHit(http: CoreDeps['http'], hit: SearchHit, signal?: AbortSignal): Promise<SearchHit | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await http.fetch(hit.url, {
      method: 'GET',
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const html = await response.text();
    const text = htmlToText(html);
    if (text.length < 200) return null;
    return { ...hit, text };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/**
 * Registry match → crawler → (only if needed) one search. Every returned page
 * belongs to an official host.
 */
export async function discoverPages(row: ProgrammeRow, options: DiscoveryOptions): Promise<PageDiscovery> {
  options.signal?.throwIfAborted();
  const university = await options.lookup.match(row);
  const officialDomains = officialDomainsFor(university, row);
  const keywords = programKeywords(row.title);

  let hits: SearchHit[] = [];
  if (university) {
    if (options.fetchPages) {
      hits = await options.fetchPages(row, university, options.signal);
    } else {
      // Two focused passes: the programme itself, then the admissions and fees
      // pages the programme page rarely repeats. Deduped, eight pages in total.
      const max = options.maxPages ?? 8;
      const total = Math.max(2, max);
      const programPages = Math.max(1, Math.floor(total / 2));
      const passes: { keywords: string[]; pages: number }[] = [
        { keywords, pages: Math.min(programPages, total) },
        { keywords: [...keywords, ...ADMIN_KEYWORDS].slice(0, 12), pages: Math.max(1, total - programPages) },
      ];
      for (const pass of passes) {
        options.signal?.throwIfAborted();
        const found = await fetchUniversityPages(
          options.deps.http,
          university,
          row.title,
          options.deps.logger,
          pass.pages,
          {
            keywords: pass.keywords,
            pageCache: options.deps.pages,
            signal: options.signal,
            deadline: options.deadline,
            timeoutMs: 5_000,
          },
        );
        const seen = new Set(hits.map((hit) => normalizeUrl(hit.url)));
        for (const hit of found) {
          if (seen.has(normalizeUrl(hit.url))) continue;
          seen.add(normalizeUrl(hit.url));
          hits.push(hit);
        }
      }
    }
  }
  options.signal?.throwIfAborted();

  const programmePageFound = hits.some(
    (hit) => pageMentionsProgramme(hit, keywords) && looksLikeProgrammePath(hit.url),
  );

  let searches = 0;
  if (!programmePageFound && officialDomains.length > 0 && options.search) {
    const query = [
      row.university.name,
      row.title,
      'undergraduate admissions entry requirements tuition fees international',
    ].join(' ');
    const found = await options.search(query, officialDomains, options.signal);
    searches = 1;
    const seen = new Set(hits.map((hit) => normalizeUrl(hit.url)));
    let hydrated = 0;
    for (const hit of found) {
      if (seen.has(normalizeUrl(hit.url))) continue;
      seen.add(normalizeUrl(hit.url));
      options.signal?.throwIfAborted();
      if (hydrated < 1 && officialDomains.length > 0) {
        const full = await hydrateHit(options.deps.http, hit, options.signal);
        if (full) {
          hits.push(full);
          hydrated += 1;
          continue;
        }
      }
      hits.push(hit);
    }
  }

  // Keep only official pages; the quote check may never pass on a third party.
  if (officialDomains.length > 0) {
    hits = hits.filter((hit) => {
      const host = hostOf(hit.url);
      if (!host) return false;
      const registrable = domainCandidates(host)[domainCandidates(host).length - 1] ?? host;
      return officialDomains.some((domain) => domainCandidates(domain).includes(registrable));
    });
  }

  const programmeHit = hits.find((hit) => pageMentionsProgramme(hit, keywords) && looksLikeProgrammePath(hit.url));
  const officialUrl = programmeHit?.url ?? university?.website ?? row.university.website ?? hits[0]?.url ?? null;

  // Keep the programme and admissions/fees pages when the cap trims the list.
  const rank = (hit: SearchHit) => {
    let score = 0;
    if (pageMentionsProgramme(hit, keywords)) score += 3;
    if (!looksLikeProgrammePath(hit.url)) score += 2;
    if (hit.text.length > 4_000) score += 1;
    return score;
  };
  const ranked = [...hits].sort((a, b) => rank(b) - rank(a));

  return {
    hits: ranked.slice(0, options.maxPages ?? 8),
    officialDomains,
    officialUrl,
    university,
    searches,
    programmePageFound: programmeHit !== undefined,
  };
}

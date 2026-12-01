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
import { domainCandidates, hostOf, normalizeText, normalizeUrl, registrableDomain, tokens } from '../normalize';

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
  /** An official programme URL the listing source itself provided (BP "visit website"). */
  sourceProgrammeUrl?: string | null;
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

function looksLikeProgrammePath(url: string): boolean {
  const path = new URL(url).pathname;
  if (/\/(admissions?|fees?|tuition|scholarships?|financial-aid|apply|application)(\/|$)/i.test(path)) {
    return false;
  }
  return !/\/(news|nieuws|events?|agenda|staff|people|alumni|blog|article|press|research|about|contact)(\/|$)/i.test(
    path,
  );
}

const LEVEL_WORDS = new Set([
  'bachelor', 'bachelors', 'master', 'masters', 'programme', 'programmes', 'program', 'programs',
  'study', 'studies', 'degree', 'honours', 'honors', 'undergraduate', 'postgraduate', 'school',
]);

/** Distinctive words of a programme title, including "science" (unlike the finder's generic set). */
function programmeWords(title: string): string[] {
  return [...new Set(tokens(title).filter((word) => word.length >= 3 && !LEVEL_WORDS.has(word)))];
}

function pathAndTitle(url: string, title: string): string {
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    path = url;
  }
  return normalizeText(`${path} ${title}`);
}

/**
 * A programme page for THIS title: the path or page title carries the title's
 * distinctive words, it is not a master's/postgraduate page, and it is not an
 * admissions/fees page. Used before any paid search.
 */
function isProgrammePage(url: string, title: string, words: string[]): boolean {
  if (words.length === 0) return false;
  if (/\/(master|masters|postgraduate|phd|doctorate)(\/|$)/i.test(url)) return false;
  if (/(enquete|enquête|insertion|debouche|débouch|temoignage|témoignage|actualite|actualité|career|careers|graduate-outcomes)/i.test(url)) {
    return false;
  }
  if (/(enquete|enquête|insertion|debouche|débouch|temoignage|témoignage|actualite|actualité|career|careers|outcomes)/i.test(title)) {
    return false;
  }
  if (!looksLikeProgrammePath(url)) return false;
  const haystack = pathAndTitle(url, title);
  const present = words.filter((word) => haystack.includes(normalizeText(word))).length;
  return present >= Math.min(words.length, 2);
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

function isOfficialHost(url: string, officialDomains: string[]): boolean {
  // Fail closed: with no official domain nothing can be treated as an official page.
  if (officialDomains.length === 0) return false;
  const host = hostOf(url);
  if (!host) return false;
  const registrable = domainCandidates(host)[domainCandidates(host).length - 1] ?? host;
  return officialDomains.some((domain) => domainCandidates(domain).includes(registrable));
}

async function fetchText(
  http: CoreDeps['http'],
  url: string,
  signal?: AbortSignal,
  timeoutMs = 4_000,
  /** null keeps the app's own user agent. */
  userAgent: string | null = BROWSER_USER_AGENT,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await http.fetch(url, {
      method: 'GET',
      headers: {
        ...(userAgent ? { 'User-Agent': userAgent } : {}),
        Accept: 'text/html,application/xml,text/plain',
      },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

interface AnchorLink {
  href: string;
  className: string;
}

function anchorLinks(html: string): AnchorLink[] {
  const out: AnchorLink[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attributes = match[1] ?? '';
    const href = /\bhref="([^"]+)"/i.exec(attributes)?.[1];
    if (!href) continue;
    out.push({
      href: href.replace(/&amp;/g, '&').trim(),
      className: /\bclass="([^"]*)"/i.exec(attributes)?.[1] ?? '',
    });
  }
  return out;
}

/**
 * The links a listing detail page publishes about the university itself: the
 * institution site and the course page the listing gives for the programme.
 * DAAD's detail page marks them with the contact-block classes.
 */
function listingPageLinks(html: string): { website: string | null; programmeUrl: string | null } {
  const web = (link: AnchorLink) => /^https?:\/\//i.test(link.href);
  const block = /<dd[^>]*\bclass="[^"]*\bc-contact__url\b[^"]*"[^>]*>([\s\S]*?)<\/dd>/i.exec(html)?.[1] ?? '';
  return {
    website: anchorLinks(html).find((link) => web(link) && /(^|\s)c-contact__link(\s|$)/.test(link.className))?.href ?? null,
    programmeUrl: anchorLinks(block).find(web)?.href ?? null,
  };
}

/** Registrable domain of a listing-provided link, or null for a portal or a malformed URL. */
function listedDomain(url: string | null): string | null {
  if (!url) return null;
  const host = hostOf(url);
  if (!host || isPortalHost(host)) return null;
  const registrable = registrableDomain(host);
  return registrable || null;
}

/**
 * A crawler record built from the site the listing links to. ROR often has no
 * entry for a private HEI, so the listing's own institution link is the only
 * way to walk the official site; nothing from this record is shown as a fact.
 */
function universityFromListing(row: ProgrammeRow, website: string): UniversityRecord {
  const host = hostOf(website) ?? '';
  return {
    ror_id: '',
    name: row.university.name,
    aliases: [],
    acronyms: [],
    country_code: row.countryCode,
    country_name: '',
    continent: null,
    city: row.city ?? null,
    lat: null,
    lng: null,
    website,
    domains: host ? [registrableDomain(host)] : [],
  };
}

/**
 * Reads the listing detail page for the university's own links; free, no search.
 *
 * No browser user agent here: DAAD's WAF answers the browser string with 403 on its own
 * programme pages while the app's own user agent gets the page (measured 2026-12-01), and a
 * 403 silently costs the open its official course link.
 */
async function readListingLinks(
  row: ProgrammeRow,
  options: DiscoveryOptions,
): Promise<{ website: string | null; programmeUrl: string | null } | null> {
  if (row.source !== 'daad') return null;
  if (options.deadline && Date.now() >= options.deadline) return null;
  const html = await fetchText(options.deps.http, row.sourceUrl, options.signal, 5_000, null);
  return html ? listingPageLinks(html) : null;
}

function sitemapLocs(xml: string): string[] {
  const out: string[] = [];
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const loc = match[1]?.trim();
    if (loc && /^https?:\/\//i.test(loc)) out.push(loc);
    if (out.length >= 60_000) break;
  }
  return out;
}

function sitemapScore(url: string, keywords: string[]): number {
  let path: string;
  try {
    const parsed = new URL(url);
    if (/\/(master|masters|postgraduate|phd|doctorate)(\/|$)/i.test(parsed.pathname)) return -1;
    path = normalizeText(parsed.pathname);
  } catch {
    return -1;
  }
  const words = keywords.map((word) => normalizeText(word)).filter(Boolean);
  const present = words.filter((word) => path.includes(word)).length;
  if (present < words.length) return -1;
  let score = present * 3;
  if (/\b(bachelor|undergraduate|programme|program|course|studies|degree)\b/.test(path)) score += 2;
  if (/\b(news|events?|staff|alumni|blog|research|contact|about|fees?|tuition|scholarships?)\b/.test(path)) {
    score -= 2;
  }
  if (/(enquete|insertion|debouche|temoignage|actualite|career|outcomes)/.test(path)) return -1;
  if (/\b(formations?|licence|bachelor|undergraduate|diplome|degree-programme)\b/.test(path)) score += 2;
  return score;
}

/**
 * No paid search yet: read the site's own sitemap and try the programme-looking
 * URLs. Returns only pages that actually mention this programme.
 */
async function sitemapProgrammeHits(
  university: UniversityRecord,
  keywords: string[],
  options: DiscoveryOptions,
  deadline: number,
): Promise<SearchHit[]> {
  if (keywords.length === 0) return [];
  const originHost = hostOf(university.website ?? `https://${university.domains[0] ?? ''}`);
  if (!originHost) return [];
  const origin = `https://${originHost}`;

  const robots = await fetchText(options.deps.http, `${origin}/robots.txt`, options.signal, 3_000);
  const declared = robots
    ? [...robots.matchAll(/^\s*sitemap:\s*(\S+)\s*$/gim)].map((match) => match[1]!).slice(0, 2)
    : [];
  const sitemaps = declared.length > 0 ? declared : [`${origin}/sitemap.xml`];

  const locs: string[] = [];
  for (const sitemap of sitemaps) {
    if (Date.now() >= deadline) break;
    const xml = await fetchText(options.deps.http, sitemap, options.signal, 4_000);
    if (!xml) continue;
    if (/<sitemapindex/i.test(xml)) {
      const children = sitemapLocs(xml)
        .filter((child) => /(course|programme|program|study|degree|education|pages)/i.test(child))
        .slice(0, 3);
      const childTexts = await Promise.all(
        children.map((child) => fetchText(options.deps.http, child, options.signal, 2_000)),
      );
      for (const childXml of childTexts) {
        if (Date.now() >= deadline) break;
        if (childXml) locs.push(...sitemapLocs(childXml));
      }
    } else {
      locs.push(...sitemapLocs(xml));
    }
    if (locs.length > 0) break;
  }

  const candidates = locs
    .map((url) => ({ url, score: sitemapScore(url, keywords) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  const hits: SearchHit[] = [];
  for (const candidate of candidates) {
    if (Date.now() >= deadline) break;
    const hit = await hydrateHit(
      options.deps.http,
      { url: candidate.url, title: '', text: '' },
      options.signal,
    );
    if (hit && isProgrammePage(hit.url, hit.title, keywords)) hits.push(hit);
  }
  return hits;
}

/**
 * Registry match → crawler → (only if needed) one search. Every returned page
 * belongs to an official host.
 */
export async function discoverPages(row: ProgrammeRow, options: DiscoveryOptions): Promise<PageDiscovery> {
  options.signal?.throwIfAborted();
  const matched = await options.lookup.match(row);
  // A listing row that links to the university (DAAD) names the official site
  // itself, often where the registry has no record; no paid search is involved.
  const listing = await readListingLinks(row, options);
  const listingDomain = listedDomain(listing?.website ?? null);
  const officialDomains = [
    ...new Set([
      ...officialDomainsFor(matched, row),
      ...(listingDomain ? [listingDomain] : []),
    ]),
  ];
  const university =
    matched ?? (listing?.website ? universityFromListing(row, listing.website) : null);
  const sourceProgrammeUrl = options.sourceProgrammeUrl ?? listing?.programmeUrl ?? null;
  const keywords = programKeywords(row.title);
  const titleWords = programmeWords(row.title);

  let hits: SearchHit[] = [];
  let sourceProgrammeFound = false;
  // Layer 0 of discovery: a programme URL the source itself gave us.
  if (sourceProgrammeUrl && isOfficialHost(sourceProgrammeUrl, officialDomains)) {
    const sourceHit = await hydrateHit(
      options.deps.http,
      { url: sourceProgrammeUrl, title: row.title, text: '' },
      options.signal,
    );
    if (sourceHit) {
      hits.push(sourceHit);
      // The listing vouches for this URL as the programme page, so a title that
      // does not overlap the row title does not block it.
      sourceProgrammeFound = true;
    }
  }

  if (university && !options.fetchPages) {
    const max = options.maxPages ?? 8;
    const total = Math.max(2, max);
    if (sourceProgrammeFound) {
      // The programme page is known; only the admissions/fees pages are missing.
      const found = await fetchUniversityPages(
        options.deps.http,
        university,
        row.title,
        options.deps.logger,
        total,
        {
          keywords: [...keywords, ...ADMIN_KEYWORDS].slice(0, 12),
          pageCache: options.deps.pages,
          signal: options.signal,
          deadline: options.deadline,
          timeoutMs: 5_000,
        },
      );
      hits.push(...found);
    } else {
      // Both focused passes in parallel (the Rust client still paces one host);
      // one looks for the programme, the other for admissions and fees.
      const programPages = Math.max(1, Math.floor(total / 2));
      const passes: { keywords: string[]; pages: number }[] = [
        { keywords, pages: Math.min(programPages, total) },
        { keywords: [...keywords, ...ADMIN_KEYWORDS].slice(0, 12), pages: Math.max(1, total - programPages) },
      ];
      const found = await Promise.allSettled(
        passes.map((pass) =>
          fetchUniversityPages(options.deps.http, university, row.title, options.deps.logger, pass.pages, {
            keywords: pass.keywords,
            pageCache: options.deps.pages,
            signal: options.signal,
            deadline: options.deadline,
            timeoutMs: 5_000,
          }),
        ),
      );
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Aborted');
      const seen = new Set<string>();
      for (const result of found) {
        if (result.status !== 'fulfilled') continue;
        for (const hit of result.value) {
          const key = normalizeUrl(hit.url);
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push(hit);
        }
      }
    }
  } else if (university && options.fetchPages) {
    hits = await options.fetchPages(row, university, options.signal);
  }
  options.signal?.throwIfAborted();

  let programmePageFound =
    sourceProgrammeFound || hits.some((hit) => isProgrammePage(hit.url, hit.title, titleWords));

  // Site sitemap before any paid search: it is free and usually lists the
  // programme pages under stable slugs.
  if (!programmePageFound && university && !options.fetchPages && officialDomains.length > 0) {
    const sitemapHits = await sitemapProgrammeHits(university, titleWords, options, Date.now() + 4_000);
    if (sitemapHits.length > 0) {
      const seen = new Set(hits.map((hit) => normalizeUrl(hit.url)));
      for (const hit of sitemapHits) {
        if (seen.has(normalizeUrl(hit.url))) continue;
        seen.add(normalizeUrl(hit.url));
        hits.push(hit);
      }
      programmePageFound = true;
    }
  }
  options.signal?.throwIfAborted();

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
    // A search result carries a provider highlight, not the page. Only text we
    // fetched ourselves may become evidence, so a result that cannot be fetched
    // is dropped instead of being quoted from its snippet.
    const fresh = found.filter((hit) => !seen.has(normalizeUrl(hit.url))).slice(0, 2);
    for (const hit of fresh) {
      options.signal?.throwIfAborted();
      const full = await hydrateHit(options.deps.http, hit, options.signal);
      if (full) hits.push(full);
    }
  }

  // Keep only official pages; the quote check may never pass on a third party.
  // No official domain means no official evidence at all (fail closed).
  hits =
    officialDomains.length === 0
      ? []
      : hits.filter((hit) => {
          const host = hostOf(hit.url);
          if (!host) return false;
          const registrable = domainCandidates(host)[domainCandidates(host).length - 1] ?? host;
          return officialDomains.some((domain) => domainCandidates(domain).includes(registrable));
        });

  const programmeHit =
    hits.find((hit) => isProgrammePage(hit.url, hit.title, titleWords)) ??
    (sourceProgrammeFound
      ? hits.find((hit) => sourceProgrammeUrl && normalizeUrl(hit.url) === normalizeUrl(sourceProgrammeUrl))
      : undefined);
  const officialUrl =
    programmeHit?.url ??
    university?.website ??
    row.university.website ??
    listing?.website ??
    hits[0]?.url ??
    null;

  // Keep the programme and admissions/fees pages when the cap trims the list.
  const rank = (hit: SearchHit) => {
    let score = 0;
    if (isProgrammePage(hit.url, hit.title, titleWords)) score += 3;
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

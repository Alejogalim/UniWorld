/**
 * Programme detail engine (plan 44, W3.B), four layers + cache:
 *
 * 0. Country rules for this student, instantly, no network.
 * 1. The listing row the student clicked (the page already renders it).
 * 2. The Bachelorsportal programme page, DOM-parsed through the webview.
 * 3. Official university pages: registry domains, crawler, at most one paid
 *    search, one extract-job call, every value quote-checked against the text.
 * 4. Personal verdicts in code, recomputed on device.
 *
 * Work is click-only, everything is abortable, and nothing is written to the
 * cache after an abort. Personal data never enters the shared detail.
 */
import type {
  CheckedFact,
  CountryRulesResult,
  DetailEvent,
  FeeStatus,
  Lang,
  LanguageTestKind,
  Money,
  PersonalVerdict,
  Profile,
  ProgrammeDetail,
  ProgrammeRow,
  FetchPort,
  FactSource,
} from '../contracts';
import { createAiClient } from '../ai/index';
import type { SearchHit, TokenUsage } from '../ai/types';
import { CitationIndex } from '../grounding/citationValidator';
import { languageName } from '../grounding/languages';
import type { RorStore } from '../grounding/rorStore';
import type { CoreDeps } from '../ports';
import { evaluateCountryRules, type CountryRulesContext } from '../rules/index';
import { languageCode } from '../sources/bachelorsportal';
import {
  cacheIsFresh,
  fingerprintsOf,
  programmeKey,
  programmeRowKey,
  sameFingerprints,
  type CachedProgrammeDetail,
  type ProgrammeDetailCache,
} from './cache';
import {
  isOfficialUrl,
  moneyConflicts,
  notPublished,
  portalSource,
  validateRawFact,
  withCandidates,
  type FactKind,
  type RawFact,
  type ValidateOptions,
} from './checked';
import {
  callDetailExtraction,
  diplomaHints,
  FEE_STATUSES,
  moneyFrom,
  withRawDefaults,
  type RawDetailExtraction,
} from './extraction';
import { createRorLookup, discoverPages, type PageDiscovery, type UniversityLookup } from './pages';
import { fetchBpPortal, type PortalResult } from './portal';
import { computeVerdicts } from './verdicts';

export { PROGRAMME_DETAIL_TTL_MS, programmeKey, programmeRowKey } from './cache';
export { computeVerdicts, cefrOf, ibThreshold } from './verdicts';
export { detailExtractionSchema, type RawDetailExtraction } from './extraction';
export type { ProgrammeDetailCache } from './cache';

/** The single paid search a discovery may run, when a provider that sells one is configured. */
type PaidSearch = (query: string, domains: string[], signal?: AbortSignal) => Promise<SearchHit[]>;

export interface ProgrammeDetailOptions {
  deps: CoreDeps;
  ror: RorStore;
  cache?: ProgrammeDetailCache;
  /** Profile loaded with the inline detail answers merged in; defaults to `deps.profile`. */
  profile?: () => Promise<Profile | null>;
  now?: () => Date;
  /** Webview/HTTP port for the Bachelorsportal page (layer 2). */
  fetchPort?: FetchPort;
  /** Injected in tests. All default to the real registry / crawler / extract job. */
  lookup?: UniversityLookup;
  discover?: (row: ProgrammeRow, signal?: AbortSignal) => Promise<PageDiscovery>;
  extract?: (hits: SearchHit[], row: ProgrammeRow, profile: Profile | null, signal?: AbortSignal) => Promise<{ raw: RawDetailExtraction; aiCalls: number }>;
  /** Layer 2 portal fetch; defaults to the Bachelorsportal webview visit when a port exists. */
  portal?: (row: ProgrammeRow, signal?: AbortSignal) => Promise<PortalResult>;
  search?: PaidSearch;
  /** Token usage of the extraction call, for the live smoke's cost per open. */
  onUsage?: (usage: TokenUsage) => void;
  rulesContext?: CountryRulesContext;
}

export interface ProgrammeDetailApi {
  programme(
    row: ProgrammeRow,
    onEvent: (event: DetailEvent) => void,
    opts?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<ProgrammeDetail>;
}

const FEE_ORDER = ['home', 'eu', 'statutory', 'international', 'exempt', 'unknown'] as const;

const NOTHING: CheckedFact<never> = {
  status: 'not_published',
  value: null,
  source: null,
  officialUrl: null,
};

function emptyDetail(row: ProgrammeRow, officialUrl: string | null, checkedAt: string): ProgrammeDetail {
  return {
    key: programmeKey(row, officialUrl),
    title: row.title,
    university: {
      name: row.university.name,
      rorId: row.university.rorId,
      website: row.university.website,
    },
    countryCode: row.countryCode,
    officialUrl,
    overview: { ...NOTHING, officialUrl },
    durationMonths: { ...NOTHING, officialUrl },
    languages: { ...NOTHING, officialUrl },
    startDates: { ...NOTHING, officialUrl },
    fees: [],
    deadlines: [],
    route: { ...NOTHING, officialUrl },
    requirements: [],
    languageTests: [],
    scholarships: { ...NOTHING, officialUrl },
    applyUrl: { ...NOTHING, officialUrl },
    checkedAt,
  };
}

/** Re-stamps every fact after a re-check of unchanged pages. */
export function touchDetail(detail: ProgrammeDetail, checkedAt: string): ProgrammeDetail {
  const clone = structuredClone(detail);
  const stamp = (fact: CheckedFact<unknown>) => {
    if (fact.source) fact.source = { ...fact.source, checkedAt };
    for (const candidate of fact.candidates ?? []) {
      candidate.source = { ...candidate.source, checkedAt };
    }
  };
  clone.checkedAt = checkedAt;
  stamp(clone.overview);
  stamp(clone.durationMonths);
  stamp(clone.languages);
  stamp(clone.startDates);
  for (const entry of clone.fees) stamp(entry.fee);
  for (const entry of clone.deadlines) stamp(entry.date);
  stamp(clone.route);
  for (const entry of clone.requirements) stamp(entry.text);
  for (const entry of clone.languageTests) stamp(entry.min);
  stamp(clone.scholarships);
  stamp(clone.applyUrl);
  return clone;
}

export function verifiedFactCount(detail: ProgrammeDetail): number {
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
  return facts.filter((fact) => fact.status === 'verified' || fact.status === 'conflicting').length;
}

/** The fee status this student has, as the country rules resolved it; null while still unknown. */
function ownFeeStatus(rules: CountryRulesResult | null): FeeStatus | null {
  const status = rules?.feeStatus.value;
  return status && status !== 'unknown' ? status : null;
}

/**
 * The fee row synthesized for the opener's own status belongs to that student,
 * not to the programme: it is dropped before the shared cache is written, and
 * re-added for whichever student opens the page next.
 */
function sharedDetail(detail: ProgrammeDetail, rules: CountryRulesResult | null): ProgrammeDetail {
  const status = ownFeeStatus(rules);
  if (!status) return detail;
  const fees = detail.fees.filter(
    (entry) => !(entry.status === status && entry.fee.status === 'not_published'),
  );
  return fees.length === detail.fees.length ? detail : { ...detail, fees };
}

/**
 * The rules' national default answers the fee question for the student's own
 * status (Germany: €0 for public HEIs), so no empty programme row is added; the
 * "Your fee status" and "National default fee" lines carry it instead.
 */
function rulesAnswerFee(rules: CountryRulesResult | null): boolean {
  return Boolean(rules?.defaultFee.value);
}

function withOwnFeeRow(detail: ProgrammeDetail, rules: CountryRulesResult | null): ProgrammeDetail {
  const status = ownFeeStatus(rules);
  if (!status || rulesAnswerFee(rules) || detail.fees.some((entry) => entry.status === status)) return detail;
  return { ...detail, fees: [...detail.fees, { status, fee: notPublished<Money>(detail.officialUrl) }] };
}

/** Only the sections that actually arrived, so a streaming page never shows a premature "Not published". */
function partialFacts(detail: ProgrammeDetail, keys: string[]): Partial<ProgrammeDetail> {
  const arrived = new Set(keys);
  const out: Partial<ProgrammeDetail> = {};
  if (arrived.has('overview')) out.overview = detail.overview;
  if (arrived.has('durationMonths')) out.durationMonths = detail.durationMonths;
  if (arrived.has('languages')) out.languages = detail.languages;
  if (arrived.has('startDates')) out.startDates = detail.startDates;
  if (arrived.has('fees')) out.fees = detail.fees;
  if (arrived.has('requirements')) out.requirements = detail.requirements;
  if (arrived.has('languageTests')) out.languageTests = detail.languageTests;
  if (arrived.has('deadlines')) out.deadlines = detail.deadlines;
  if (arrived.has('route')) out.route = detail.route;
  if (arrived.has('scholarships')) out.scholarships = detail.scholarships;
  if (arrived.has('applyUrl')) out.applyUrl = detail.applyUrl;
  return out;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Aborted');
}

/** Page discovery gets 10s; the whole open is cancelled at 40s so nothing runs forever. */
const DETAIL_PAGE_DEADLINE_MS = 10_000;
const RUN_BUDGET_MS = 40_000;
/** First facts are capped at 12s: whatever sections streamed by then are shown. */
const EXTRACT_TIMEOUT_MS = 12_000;
const MAX_PAGES_PER_OPEN = 5;

/** The listing row's value as a credited fact (never "official", never a guess). */
function listingFact<T>(row: ProgrammeRow, value: T, shown: string): CheckedFact<T> {
  return { status: 'verified', value, source: portalSource(row, shown), officialUrl: null };
}

/**
 * The official page wins; when it published no value the listing row fills the
 * field (with its credit and link), and a listing value that disagrees becomes
 * the second, quoted value of a `conflicting` fact.
 */
function withListing<T>(
  official: CheckedFact<T>,
  row: ProgrammeRow,
  value: T | null | undefined,
  shown: string,
): CheckedFact<T> {
  if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) return official;
  if (official.status === 'verified' || official.status === 'conflicting') {
    return withCandidates(official, { value, source: portalSource(row, shown) });
  }
  return listingFact(row, value, shown);
}

/** Programme fields: the official page's value first, the listing row's second. */
function withListingFields(detail: ProgrammeDetail, row: ProgrammeRow): ProgrammeDetail {
  const languages = withListing(
    detail.languages,
    row,
    row.languages,
    (row.languages ?? []).map(languageName).join(', '),
  );
  return {
    ...detail,
    durationMonths: withListing(
      detail.durationMonths,
      row,
      row.durationMonths,
      row.durationMonths ? `${row.durationMonths} months` : '',
    ),
    languages: languages.value
      ? { ...languages, value: languages.value.map((name) => (languageCode(name) ?? name) as Lang) }
      : languages,
    startDates: withListing(detail.startDates, row, row.startDates, (row.startDates ?? []).join(', ')),
  };
}

/**
 * Builds the verified detail from one extraction. Everything untrusted passes
 * `validateRawFact`; the listing's own values fill the fields the official pages
 * do not publish, and become a `conflicting` candidate when they disagree.
 */
export function buildDetail(options: {
  row: ProgrammeRow;
  raw: RawDetailExtraction;
  hits: SearchHit[];
  officialUrl: string | null;
  officialDomains: string[];
  checkedAt: string;
  rules: CountryRulesResult | null;
}): ProgrammeDetail {
  const { row, raw, hits, officialUrl, officialDomains, checkedAt, rules } = options;
  const index = CitationIndex.fromHits(hits);
  const base = emptyDetail(row, officialUrl, checkedAt);
  const context = (kind: FactKind): ValidateOptions => ({
    kind,
    checkedAt,
    officialDomains,
    officialUrl,
  });

  const overview = validateRawFact(raw.overview as RawFact<string>, index, context('string'));
  const durationMonths = validateRawFact(raw.durationMonths, index, context('number'));
  const languages = validateRawFact(raw.languages, index, context('string_array'));
  const startDates = validateRawFact(raw.startDates, index, context('string_array'));
  const routeFact = validateRawFact<string>(
    raw.route?.name
      ? { value: raw.route.name, sourceUrl: raw.route.sourceUrl, quote: raw.route.quote }
      : null,
    index,
    context('string'),
  );
  const routeUrl = raw.route?.url?.trim();
  const route: CheckedFact<{ name: string; url: string }> =
    routeFact.status === 'verified' && routeFact.value && routeUrl && /^https?:\/\//i.test(routeUrl)
      ? {
          status: 'verified',
          value: { name: routeFact.value, url: routeUrl },
          source: routeFact.source,
          officialUrl: null,
        }
      : notPublished<{ name: string; url: string }>(officialUrl);
  const scholarships = validateRawFact(raw.scholarships as RawFact<string>, index, context('string'));
  let applyUrl = validateRawFact(raw.applyUrl as RawFact<string>, index, context('url'));
  if (applyUrl.status === 'verified' && applyUrl.value && !isOfficialUrl(applyUrl.value, officialDomains)) {
    applyUrl = notPublished<string>(officialUrl);
  }

  const feeStatus = rules?.feeStatus.value && rules.feeStatus.value !== 'unknown' ? rules.feeStatus.value : 'international';
  const fees = raw.fees
    .map((entry) => {
      const status = FEE_STATUSES.find((value) => value === entry.status) ?? null;
      if (!status) return null;
      const money = moneyFrom(entry.amount, entry.currency, entry.period);
      const fact = validateRawFact<Money>(
        money
          ? { value: money, sourceUrl: entry.sourceUrl, quote: entry.quote }
          : null,
        index,
        context('money'),
      );
      return { status, fee: fact };
    })
    .filter((entry): entry is { status: typeof FEE_STATUSES[number]; fee: CheckedFact<Money> } => entry !== null)
    .sort((a, b) => FEE_ORDER.indexOf(a.status) - FEE_ORDER.indexOf(b.status));
  // The student's own status gets a row when the page publishes other statuses
  // and the national rules cannot answer for them.
  if (!fees.some((entry) => entry.status === feeStatus) && !rulesAnswerFee(rules)) {
    fees.push({ status: feeStatus, fee: notPublished<Money>(officialUrl) });
  }

  // Official page beats the listing and the national rule. Same currency and
  // period only, so a geo-localized portal figure never fakes a conflict.
  const officialForStudent =
    fees.find((entry) => entry.status === feeStatus) ?? fees.find((entry) => entry.status === 'international');
  if (officialForStudent?.fee.status === 'verified' && officialForStudent.fee.value) {
    const candidates: { value: Money; source: FactSource }[] = [];
    if (row.tuition) {
      const portalMoney: Money = {
        amount: row.tuition.amount,
        currency: row.tuition.currency,
        period: row.tuition.period,
      };
      if (moneyConflicts(officialForStudent.fee.value, portalMoney)) {
        candidates.push({ value: portalMoney, source: portalSource(row, row.tuition.asShown) });
      }
    }
    const ruleFee = rules?.defaultFee;
    if (
      ruleFee?.value &&
      ruleFee.citation?.note &&
      moneyConflicts(officialForStudent.fee.value, ruleFee.value)
    ) {
      candidates.push({
        value: ruleFee.value,
        source: { url: ruleFee.citation.url, quote: ruleFee.citation.note, kind: 'rules', checkedAt },
      });
    }
    if (candidates.length > 0) {
      officialForStudent.fee = withCandidates(officialForStudent.fee, candidates[0]!);
      if (candidates.length > 1) {
        officialForStudent.fee.candidates = [...(officialForStudent.fee.candidates ?? []), ...candidates.slice(1)];
      }
    }
  }

  const deadlines = raw.deadlines
    .map((entry) => {
      const label = entry.label?.trim();
      const intake = entry.intake?.trim();
      if (!label || !intake) return null;
      const date = validateRawFact<string>(
        entry.date ? { value: entry.date, sourceUrl: entry.sourceUrl, quote: entry.quote } : null,
        index,
        context('date'),
      );
      return { intake, label, date };
    })
    .filter((entry): entry is { intake: string; label: string; date: CheckedFact<string> } => entry !== null);

  const requirements = raw.requirements
    .map((entry) => {
      const diploma = entry.diploma?.trim();
      if (!diploma) return null;
      const text = validateRawFact<string>(
        entry.text ? { value: entry.text, sourceUrl: entry.sourceUrl, quote: entry.quote } : null,
        index,
        context('string'),
      );
      return { diploma, text };
    })
    .filter(
      (entry): entry is { diploma: string; text: CheckedFact<string> } =>
        entry !== null && (entry.text.status === 'verified' || entry.text.status === 'conflicting'),
    );

  const languageTests = raw.languageTests
    .map((entry) => {
      const kind = entry.kind?.trim();
      const lang = entry.lang?.trim().toLowerCase();
      if (!kind || !lang) return null;
      const min = validateRawFact<number>(
        typeof entry.min === 'number'
          ? { value: entry.min, sourceUrl: entry.sourceUrl, quote: entry.quote }
          : null,
        index,
        context('number'),
      );
      if (min.status !== 'verified' && min.status !== 'conflicting') return null;
      return { kind: kind as LanguageTestKind | string, lang, min };
    })
    .filter((entry): entry is { kind: LanguageTestKind | string; lang: string; min: CheckedFact<number> } => entry !== null);

  return withListingFields(
    {
      ...base,
      officialUrl: officialUrl ?? base.officialUrl,
      overview,
      durationMonths,
      languages,
      startDates,
      fees,
      deadlines,
      route,
      requirements,
      languageTests,
      scholarships,
      applyUrl,
    },
    row,
  );
}

function usageOf(started: number, pages: number, searches: number, aiCalls: number) {
  return { pages, searches, aiCalls, ms: Date.now() - started };
}

/** The one paid search of an open: OpenRouter web search, official domains only. */
async function openRouterSearch(
  deps: CoreDeps,
  query: string,
  domains: string[],
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const key = await deps.secrets.get('openrouter');
  if (!key?.trim()) return [];
  const client = await createAiClient('openrouter', deps, { signal });
  return client.search([query], { allowedDomains: domains, maxResults: 5, signal });
}

/**
 * A search port, or none: the paid search needs an OpenRouter key, and nobody else sells one.
 * Discovery's last resort, and only when the user has an OpenRouter key. CommandCode — the
 * provider the extract/rank jobs run on — serves no web search (its `/chat/completions` has no
 * search tool, and the `/responses` `web_search` tool is refused under zero data retention), so
 * there is no cheaper paid route: without an OpenRouter key discovery relies on the ROR domains,
 * the listing links (DAAD/BP), the crawler and the sitemap. Without this check the search port
 * would still be built without a key, counting a "paid search" that never left the device.
 */
async function paidSearchPort(deps: CoreDeps): Promise<PaidSearch | undefined> {
  const key = await deps.secrets.get('openrouter').catch(() => null);
  if (!key?.trim()) return undefined;
  return (query, domains, signal) => openRouterSearch(deps, query, domains, signal);
}

export function createProgrammeDetail(options: ProgrammeDetailOptions): ProgrammeDetailApi {
  const { deps } = options;
  const now = options.now ?? (() => deps.now?.() ?? new Date());
  const lookup = options.lookup ?? createRorLookup(options.ror);
  const profileLoader = options.profile ?? (() => deps.profile.get());

  async function runProgramme(
    row: ProgrammeRow,
    onEvent: (event: DetailEvent) => void,
    opts: { refresh?: boolean; signal?: AbortSignal },
    signal: AbortSignal,
  ): Promise<ProgrammeDetail> {
    const caller = opts.signal;
    const started = Date.now();
    signal.throwIfAborted();

    const profile = await profileLoader();
    signal?.throwIfAborted();

    const rules = profile ? evaluateCountryRules(row.countryCode, profile, options.rulesContext) : null;
    if (rules) onEvent({ type: 'rules', rules });

    const rowKey = programmeRowKey(row);
    const cached = options.cache ? await options.cache.get(rowKey) : null;
    if (cached && cacheIsFresh(cached.checkedAt, now()) && !opts.refresh) {
      signal?.throwIfAborted();
      const detail = withOwnFeeRow(cached.detail, rules);
      if (profile) onEvent({ type: 'verdicts', verdicts: computeVerdicts(detail, rules, profile, now().getTime()) });
      onEvent({ type: 'done', detail, usage: usageOf(started, 0, 0, 0) });
      return detail;
    }

    // Layer 2: the portal page (BP only). A failure here never stops the page.
    let portalRow = row;
    let sourceProgrammeUrl: string | null = null;
    if (row.source === 'bachelorsportal') {
      try {
        const portalFn =
          options.portal ??
          (options.fetchPort
            ? (target: ProgrammeRow, sig?: AbortSignal) =>
                fetchBpPortal(target, options.fetchPort!, deps, sig)
            : null);
        if (portalFn) {
          const portal = await portalFn(row, signal);
          portalRow = { ...row, ...portal.row, sourceKey: row.sourceKey, sourceUrl: row.sourceUrl };
          sourceProgrammeUrl = portal.officialUrl;
          onEvent({ type: 'portal', row: portalRow });
        }
      } catch (error) {
        if (caller?.aborted) throw abortError(caller);
        deps.logger?.warn?.(`Bachelorsportal page failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    signal?.throwIfAborted();

    // Layer 3: official pages.
    onEvent({ type: 'stage', stage: 'finding_pages' });
    // Resolved once per open, before discovery: `discoverPages` runs the paid search only when
    // the crawler and the sitemap found no programme page, and only if this port exists.
    const search = options.search ?? (options.discover ? undefined : await paidSearchPort(deps));
    const discover =
      options.discover ??
      ((target: ProgrammeRow, sig?: AbortSignal) =>
        discoverPages(target, {
          deps,
          lookup,
          sourceProgrammeUrl,
          search,
          signal: sig,
          deadline: started + DETAIL_PAGE_DEADLINE_MS,
          maxPages: MAX_PAGES_PER_OPEN,
        }));
    let discovery: PageDiscovery | null = null;
    try {
      discovery = await discover(portalRow, signal);
    } catch (error) {
      if (caller?.aborted) throw abortError(caller);
      deps.logger?.warn?.(`Official page discovery failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (caller?.aborted) throw abortError(caller);
    onEvent({ type: 'stage', stage: 'reading' });

    if (!discovery || discovery.hits.length === 0) {
      const officialUrl = discovery?.officialUrl ?? portalRow.university.website ?? null;
      const detail = withListingFields(emptyDetail(portalRow, officialUrl, now().toISOString()), portalRow);
      detail.fees =
        rules && !rulesAnswerFee(rules)
          ? [{ status: rules.feeStatus.value, fee: notPublished<Money>(officialUrl) }]
          : [];
      if (profile) onEvent({ type: 'verdicts', verdicts: computeVerdicts(detail, rules, profile, now().getTime()) });
      onEvent({ type: 'done', detail, usage: usageOf(started, 0, discovery?.searches ?? 0, 0) });
      return detail;
    }

    // Unchanged pages: no AI call, only a fresh checked date.
    const fingerprints = fingerprintsOf(discovery.hits);
    if (cached && sameFingerprints(cached.fingerprints, fingerprints)) {
      const detail = withOwnFeeRow(touchDetail(cached.detail, now().toISOString()), rules);
      if (options.cache) {
        await options.cache.put(rowKey, {
          detail: sharedDetail(detail, rules),
          fingerprints,
          checkedAt: detail.checkedAt,
        });
      }
      if (profile) onEvent({ type: 'verdicts', verdicts: computeVerdicts(detail, rules, profile, now().getTime()) });
      onEvent({ type: 'done', detail, usage: usageOf(started, discovery.hits.length, discovery.searches, 0) });
      return detail;
    }

    let partialRaw: Partial<RawDetailExtraction> = {};
    const emitPartial = (sections: Partial<RawDetailExtraction>) => {
      partialRaw = { ...partialRaw, ...sections };
      const keys = Object.keys(partialRaw);
      if (keys.length === 0) return;
      const partialDetail = buildDetail({
        row: portalRow,
        raw: withRawDefaults(partialRaw),
        hits: discovery.hits,
        officialUrl: discovery.officialUrl,
        officialDomains: discovery.officialDomains,
        checkedAt: now().toISOString(),
        rules,
      });
      const event = partialFacts(partialDetail, keys);
      if (Object.keys(event).length > 0) onEvent({ type: 'facts', detail: event });
    };
    const extract =
      options.extract ??
      ((hits: SearchHit[], target: ProgrammeRow, who: Profile | null, sig?: AbortSignal) =>
        callDetailExtraction(deps, hits, {
          universityName: target.university.name,
          title: target.title,
          countryCode: target.countryCode,
          diplomaHints: diplomaHints(who),
        }, sig, emitPartial, options.onUsage));

    let aiCalls = 0;
    let detail: ProgrammeDetail;
    let partialOnly = false;
    const extractController = new AbortController();
    const extractTimer = setTimeout(
      () => extractController.abort(new Error('Extraction timed out')),
      EXTRACT_TIMEOUT_MS,
    );
    const forwardExtractAbort = () => extractController.abort(signal.reason);
    signal.addEventListener('abort', forwardExtractAbort, { once: true });
    try {
      onEvent({ type: 'stage', stage: 'extracting' });
      const result = await extract(discovery.hits, portalRow, profile, extractController.signal);
      aiCalls = result.aiCalls;
      if (caller?.aborted) throw abortError(caller);
      detail = buildDetail({
        row: portalRow,
        raw: result.raw,
        hits: discovery.hits,
        officialUrl: discovery.officialUrl,
        officialDomains: discovery.officialDomains,
        checkedAt: now().toISOString(),
        rules,
      });
      // Sections fill in one by one instead of appearing all at once.
      onEvent({
        type: 'facts',
        detail: {
          overview: detail.overview,
          durationMonths: detail.durationMonths,
          languages: detail.languages,
          startDates: detail.startDates,
        },
      });
      onEvent({
        type: 'facts',
        detail: {
          fees: detail.fees,
          requirements: detail.requirements,
          languageTests: detail.languageTests,
        },
      });
      onEvent({
        type: 'facts',
        detail: {
          deadlines: detail.deadlines,
          route: detail.route,
          scholarships: detail.scholarships,
          applyUrl: detail.applyUrl,
          officialUrl: detail.officialUrl,
        },
      });
    } catch (error) {
      if (caller?.aborted) throw abortError(caller);
      partialOnly = true;
      deps.logger?.warn?.(`Programme extraction failed: ${error instanceof Error ? error.message : String(error)}`);
      detail = buildDetail({
        row: portalRow,
        raw: withRawDefaults(partialRaw),
        hits: discovery.hits,
        officialUrl: discovery.officialUrl,
        officialDomains: discovery.officialDomains,
        checkedAt: now().toISOString(),
        rules,
      });
      const streamed = partialFacts(detail, Object.keys(partialRaw));
      if (Object.keys(streamed).length > 0) onEvent({ type: 'facts', detail: streamed });
    } finally {
      clearTimeout(extractTimer);
      signal.removeEventListener('abort', forwardExtractAbort);
    }

    if (caller?.aborted) throw abortError(caller);
    if (options.cache && !partialOnly && verifiedFactCount(detail) > 0 && !signal.aborted) {
      await options.cache.put(rowKey, {
        detail: sharedDetail(detail, rules),
        fingerprints,
        checkedAt: detail.checkedAt,
      });
    }

    if (profile) onEvent({ type: 'verdicts', verdicts: computeVerdicts(detail, rules, profile, now().getTime()) });
    onEvent({ type: 'done', detail, usage: usageOf(started, discovery.hits.length, discovery.searches, aiCalls) });
    return detail;
  }

  async function programme(
    row: ProgrammeRow,
    onEvent: (event: DetailEvent) => void,
    opts: { refresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<ProgrammeDetail> {
    const controller = new AbortController();
    const caller = opts.signal;
    const forward = () => controller.abort(caller?.reason);
    if (caller?.aborted) forward();
    caller?.addEventListener('abort', forward, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('Programme detail timed out')), RUN_BUDGET_MS);
    try {
      return await runProgramme(row, onEvent, opts, controller.signal);
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener('abort', forward);
    }
  }

  return { programme };
}

export type { CachedProgrammeDetail, PersonalVerdict };

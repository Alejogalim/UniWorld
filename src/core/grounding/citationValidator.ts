import type { Fact } from '../contracts';
import { QUOTE_MAX_WORDS, QUOTE_MIN_WORDS } from '../config';
import {
  domainCandidates,
  hostOf,
  normalizeText,
  normalizeUrl,
  tokens,
  wordCount,
} from '../normalize';
import { languageName, languagesInText } from './languages';

/** Invisible characters some sites put inside words: zero-width space/joiners, word joiner, BOM, soft hyphen. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
/** Typographic ligatures (U+FB00..U+FB06, e.g. the fi ligature) become plain letters. Digits are never touched. */
const LIGATURES = /[\uFB00-\uFB06]/g;
/** A quote shortened by the model with "..." or "…" (optionally in brackets). */
const ELLIPSIS = /\s*\[?(?:\.\.\.|…)\]?\s*/;

/**
 * Quote/source normalisation: `normalizeText` (case, diacritics, quotes,
 * apostrophes, dashes, punctuation, whitespace) plus invisible characters
 * removed and ligatures expanded. Applied to both sides of every quote check.
 */
export function normalizeQuoteText(input: string): string {
  return normalizeText(
    input.replace(INVISIBLE, '').replace(LIGATURES, (char) => char.normalize('NFKC')),
  );
}

/**
 * Exact match after normalisation. A quote the model shortened with "..." /
 * "…" passes only when every piece (2+ words each) appears verbatim.
 */
function quoteInText(quote: string, normalizedText: string): boolean {
  const whole = normalizeQuoteText(quote);
  if (!whole) return false;
  if (normalizedText.includes(whole)) return true;
  if (!ELLIPSIS.test(quote)) return false;
  const pieces = quote.split(ELLIPSIS).map(normalizeQuoteText).filter(Boolean);
  if (pieces.length < 2) return false;
  return pieces.every((piece) => piece.split(' ').length >= 2 && normalizedText.includes(piece));
}

export type FactKind = 'text' | 'tuition' | 'languages' | 'exams' | 'date' | 'url' | 'any';

export interface SourceQuote {
  value: string | string[] | null;
  sourceUrl: string | null;
  quote: string | null;
}

export interface ValidateOptions {
  kind?: FactKind;
  /** Domains/URLs that count as an "official" source for this university. */
  officialDomains?: string[];
  checkedAt?: string;
  /**
   * Minimum token-overlap ratio for plain text values. Used for the high-stakes
   * detail kinds (scholarships, requirements) where a loose match is not
   * evidence enough; the default keeps the general 0.45 threshold.
   */
  minTokenSupport?: number;
}

interface SourceEntry {
  url: string;
  text: string;
  normalized: string;
}

/** The text the search actually returned, keyed by canonical URL. */
export class CitationIndex {
  private readonly entries = new Map<string, SourceEntry>();

  static fromHits(hits: { url: string; text: string; title?: string }[]): CitationIndex {
    const index = new CitationIndex();
    for (const hit of hits) {
      const key = normalizeUrl(hit.url);
      const existing = index.entries.get(key);
      if (existing) existing.text = `${existing.text}\n${hit.text}`;
      else index.entries.set(key, { url: hit.url, text: hit.text, normalized: '' });
    }
    for (const entry of index.entries.values()) entry.normalized = normalizeQuoteText(entry.text);
    return index;
  }

  has(url: string): boolean {
    return this.entries.has(normalizeUrl(url));
  }

  canonicalUrl(url: string): string | null {
    return this.entries.get(normalizeUrl(url))?.url ?? null;
  }

  textFor(url: string): string | null {
    return this.entries.get(normalizeUrl(url))?.text ?? null;
  }

  normalizedFor(url: string): string | null {
    return this.entries.get(normalizeUrl(url))?.normalized ?? null;
  }

  urls(): string[] {
    return [...this.entries.values()].map((entry) => entry.url);
  }

  get size(): number {
    return this.entries.size;
  }
}

function officialMatch(url: string, officialDomains: string[] | undefined): boolean {
  if (!officialDomains || officialDomains.length === 0) return false;
  const host = hostOf(url);
  if (!host) return false;
  const hosts = new Set<string>();
  for (const entry of officialDomains) {
    const entryHost = hostOf(entry) ?? entry.replace(/^https?:\/\//i, '').split('/')[0];
    if (!entryHost) continue;
    for (const candidate of domainCandidates(entryHost.toLowerCase())) hosts.add(candidate);
  }
  return domainCandidates(host).some((candidate) => hosts.has(candidate));
}

function nullFact<T>(checkedAt: string, sourceKind: 'official' | 'third_party'): Fact<T> {
  return { value: null, sourceUrl: null, quote: null, sourceKind, checkedAt };
}

const SIGNIFICANT_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'has',
  'have',
  'will',
  'all',
  'any',
  'its',
  'their',
  'our',
  'your',
  'you',
  'per',
  'into',
  'over',
  'under',
  'about',
  'also',
  'more',
  'most',
  'some',
  'such',
  'than',
  'then',
  'they',
  'them',
  'there',
  'these',
  'those',
  'which',
  'when',
  'where',
  'what',
  'who',
]);

function significant(input: string): string[] {
  return tokens(input).filter((t) => t.length >= 3 && !SIGNIFICANT_STOPWORDS.has(t));
}

function tokenSupport(value: string, quoteNormalized: string, minRatio: number): boolean {
  const valueTokens = significant(value);
  if (valueTokens.length === 0) {
    const normalized = normalizeText(value);
    return normalized.length > 0 && quoteNormalized.includes(normalized);
  }
  let shared = 0;
  for (const token of valueTokens) if (quoteNormalized.includes(token)) shared++;
  const required = Math.max(1, Math.ceil(valueTokens.length * minRatio));
  return shared >= required;
}

/**
 * Only markers that state free tuition itself. "Scholarship" and "covered" are
 * excluded on purpose: a scholarship quote must not verify the value "Free" —
 * it usually covers only part of the fees, for a subset of students.
 */
const FREE_QUOTE_MARKERS = [
  'free',
  'no tuition',
  'no fees',
  'tuition-free',
  'tuition free',
  'gratis',
  'kostenlos',
  'free of charge',
  'waived',
];

/**
 * Whole amounts in normalised text. Thousand separators are already spaces after
 * `normalizeText`, so "12 000" and "12000" both yield "12000"; "12000" in "15000" does not match.
 */
const AMOUNT = /\d{1,3}(?: \d{3})+(?!\d)|\d+/g;
function amountsIn(normalized: string): string[] {
  return (normalized.match(AMOUNT) ?? []).map((amount) => amount.replace(/ /g, ''));
}

function tuitionSupport(value: string, quoteNormalized: string): boolean {
  const normalizedValue = normalizeText(value);
  const looksFree =
    /\b(free|no tuition|tuition free|tuition-free|free of charge|gratis|kostenlos|scholarship)\b/.test(
      normalizedValue,
    ) || normalizedValue === 'free';
  if (looksFree) {
    return FREE_QUOTE_MARKERS.some((marker) => quoteNormalized.includes(marker));
  }
  const amounts = amountsIn(normalizedValue);
  if (amounts.length > 0) {
    const quoteAmounts = amountsIn(quoteNormalized);
    if (amounts.length >= 2) {
      // A range ("€2,000–5,000") is supported when the quote cites either bound.
      const lower = amounts.reduce((a, b) => (Number(b) < Number(a) ? b : a));
      const upper = amounts.reduce((a, b) => (Number(b) > Number(a) ? b : a));
      return quoteAmounts.includes(lower) || quoteAmounts.includes(upper);
    }
    // A single amount must be the whole figure in the quote.
    return quoteAmounts.includes(amounts[0]!);
  }
  return tokenSupport(value, quoteNormalized, 0.5);
}

function languagesSupport(value: string[], quoteNormalized: string): boolean {
  const quoteLanguages = new Set(languagesInText(quoteNormalized));
  const valueLanguages = new Set(languagesInText(value.join(' ')));
  if (valueLanguages.size > 0) {
    for (const code of valueLanguages) {
      if (!quoteLanguages.has(code)) {
        const name = normalizeText(languageName(code));
        if (!name || !quoteNormalized.includes(name)) return false;
      }
    }
    return true;
  }
  return value.every((entry) => tokenSupport(entry, quoteNormalized, 0.5));
}

/**
 * Every exam the model listed must appear in the quote: each item matched by
 * token pairs, and number-bearing items must match their numbers ("IELTS 7.5"
 * is not evidence for "IELTS 6.5"). Partial lists (ceil/2) were the old rule;
 * a half-hallucinated exam list must not survive.
 */
function examsSupport(value: string[], quoteNormalized: string): boolean {
  if (value.length === 0) return false;
  const quoteTokens = new Set(tokens(quoteNormalized));
  for (const item of value) {
    const itemTokens = tokens(item);
    if (itemTokens.length === 0) return false;
    // normalizeText turns "6.5" into "6 5", so numbers must be read from the
    // normalized forms on both sides for the pair check to match.
    const itemNormalized = normalizeText(item);
    const itemNumbers = itemNormalized.match(/\d+/g) ?? [];
    const quoteNumbers = new Set(quoteNormalized.match(/\d+/g) ?? []);
    for (const number of itemNumbers) {
      if (!quoteNumbers.has(number)) return false;
    }
    if (!itemTokens.some((token) => quoteTokens.has(token))) return false;
  }
  return true;
}

function dateSupport(value: string, quoteNormalized: string): boolean {
  const normalizedValue = normalizeText(value);
  const numbers = normalizedValue.match(/\d+/g) ?? [];
  if (numbers.length === 0) return tokenSupport(value, quoteNormalized, 0.5);
  // Compare whole numbers without leading zeros ("05" == "5"), never as substrings.
  const plain = (n: string) => String(Number(n));
  const quoteNumbers = new Set((quoteNormalized.match(/\d+/g) ?? []).map(plain));
  let required = numbers;
  // An ISO date (2027-01-15) has a numeric month that the quote may spell out ("January"): check year and day.
  const iso = /\b(\d{4}) (\d{1,2}) (\d{1,2})\b|\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(value);
  if (iso) {
    const year = iso[1] ?? iso[4];
    const day = iso[3] ?? iso[6];
    required = [year, day];
  }
  // Every remaining number (the day and the 4-digit year) must be a whole number in the quote.
  return required.every((number) => quoteNumbers.has(plain(number)));
}

/**
 * A claimed URL is only verified when the page itself gives evidence for it:
 * either the quote/page states the URL (host at minimum, and its path when the
 * value has one), or the claimed URL points at the source page itself. A shared
 * domain alone is not evidence — any admissions page could "prove" any link.
 */
function urlSupport(value: string, quoteNormalized: string, sourceUrl: string | null): boolean {
  const valueHost = hostOf(value);
  const sourceHost = sourceUrl ? hostOf(sourceUrl) : null;
  if (valueHost && sourceHost) {
    const valueDomains = domainCandidates(valueHost);
    const sourceDomains = domainCandidates(sourceHost);
    // Same registrable domain: only accept when the page is the claimed URL
    // itself, or states the URL's path (e.g. "apply at /apply/international").
    if (valueDomains.some((domain) => sourceDomains.includes(domain))) {
      if (sourceUrl && normalizeUrl(sourceUrl) === normalizeUrl(value)) return true;
      let valuePath: string | null = null;
      try {
        const path = new URL(value).pathname;
        valuePath = path && path !== '/' ? path : null;
      } catch {
        valuePath = null;
      }
      if (!valuePath) return true;
      return quoteNormalized.includes(normalizeText(valuePath));
    }
  }
  // Different domains: the quote/page text must carry the claimed URL evidence.
  const normalizedHost = valueHost ? normalizeText(valueHost) : normalizeText(value);
  if (normalizedHost && quoteNormalized.includes(normalizedHost)) {
    return true;
  }
  return tokenSupport(valueHost ?? value, quoteNormalized, 0.5);
}

function supportsValue(
  value: unknown,
  quoteNormalized: string,
  kind: FactKind,
  sourceUrl: string | null,
  minTokenSupport = 0.45,
): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    switch (kind) {
      case 'tuition':
        return tuitionSupport(value, quoteNormalized);
      case 'date':
        return dateSupport(value, quoteNormalized);
      case 'url':
        return urlSupport(value, quoteNormalized, sourceUrl);
      case 'text':
        return tokenSupport(value, quoteNormalized, minTokenSupport);
      default:
        return tokenSupport(value, quoteNormalized, 0.5);
    }
  }
  if (Array.isArray(value)) {
    const strings = value.filter((entry): entry is string => typeof entry === 'string');
    if (strings.length === 0) return false;
    switch (kind) {
      case 'languages':
        return languagesSupport(strings, quoteNormalized);
      case 'exams':
        return examsSupport(strings, quoteNormalized);
      default:
        return strings.every((entry) => tokenSupport(entry, quoteNormalized, 0.4));
    }
  }
  return true;
}

/**
 * Design §7.3 step 4 and §12, "never relax this check":
 * - the source URL must be one the search returned,
 * - the quote must appear in that URL's returned text after normalization,
 * - the quote must support the claimed value.
 * Anything else becomes `null` ("Not found — check official site").
 */
export function validateFact<T extends string | string[]>(
  source: SourceQuote,
  index: CitationIndex,
  options: ValidateOptions = {},
): Fact<T> {
  const checkedAt = options.checkedAt ?? new Date().toISOString();
  const kind = options.kind ?? 'any';
  const official = officialMatch(source.sourceUrl ?? '', options.officialDomains);
  const sourceKind: 'official' | 'third_party' = official ? 'official' : 'third_party';

  if (source.value === null || source.sourceUrl === null || source.quote === null) {
    return nullFact<T>(checkedAt, sourceKind);
  }

  const quote = source.quote.trim();
  const wordTotal = wordCount(quote);
  if (wordTotal < QUOTE_MIN_WORDS || wordTotal > QUOTE_MAX_WORDS) {
    return nullFact<T>(checkedAt, sourceKind);
  }

  const entry = index.canonicalUrl(source.sourceUrl);
  const normalizedText = index.normalizedFor(source.sourceUrl);
  if (!entry || normalizedText === null) {
    return nullFact<T>(checkedAt, sourceKind);
  }

  if (!quoteInText(quote, normalizedText)) {
    return nullFact<T>(checkedAt, sourceKind);
  }

  // The value must be supported by the quote itself, not by any words elsewhere on the page.
  if (!supportsValue(source.value, normalizeQuoteText(quote), kind, entry, options.minTokenSupport)) {
    return nullFact<T>(checkedAt, sourceKind);
  }

  return {
    value: source.value as T,
    sourceUrl: entry,
    quote,
    sourceKind,
    checkedAt,
  };
}

export function validateStringFact(
  source: SourceQuote,
  index: CitationIndex,
  options: ValidateOptions = {},
): Fact<string> {
  return validateFact<string>(source, index, options);
}

export function validateStringArrayFact(
  source: SourceQuote,
  index: CitationIndex,
  options: ValidateOptions = {},
): Fact<string[]> {
  return validateFact<string[]>(source, index, options);
}

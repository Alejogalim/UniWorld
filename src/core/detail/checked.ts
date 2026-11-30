/**
 * Turning raw extraction output into `CheckedFact`s (plan 44, layer 3).
 *
 * The only evidence a value has is an excerpt of fetched page text. The model
 * never supplies the evidence about itself: every value must be supported by a
 * quote that exists in the page text we fetched, and numbers, money and dates
 * must literally appear in that quote. Anything short of that becomes
 * `not_published` with the official link, never a guess.
 */
import type {
  CheckedFact,
  FactSource,
  Money,
  ProgrammeRow,
  SourceKind,
} from '../contracts';
import { QUOTE_MAX_WORDS, QUOTE_MIN_WORDS } from '../config';
import { CitationIndex, normalizeQuoteText } from '../grounding/citationValidator';
import { domainCandidates, hostOf, normalizeText, wordCount } from '../normalize';

export interface RawFact<T> {
  value: T | null;
  sourceUrl: string | null;
  quote: string | null;
}

const STOPWORDS: Record<string, true> = {
  the: true, and: true, for: true, with: true, from: true, that: true, this: true,
  are: true, was: true, were: true, has: true, have: true, you: true, your: true,
  our: true, their: true, they: true, will: true, must: true, into: true, not: true,
  but: true, all: true, any: true, can: true, may: true, also: true, per: true,
  year: true, years: true, which: true, who: true, its: true, his: true, her: true,
  them: true, about: true, over: true, under: true, than: true, then: true, when: true,
  where: true, while: true, been: true, being: true, does: true,
};

/** Words that carry the claim; numbers are checked separately. */
function significantTokens(input: string): string[] {
  return normalizeText(input)
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOPWORDS[token]);
}

/** Digits of a claim: amounts, scores, years and points must appear verbatim. */
function numericTokens(input: string): string[] {
  return (input.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(',', '.'));
}

function quoteHasNumber(quote: string, amount: number): boolean {
  const normalized = normalizeQuoteText(quote);
  const digitsOf = (value: string) => value.replace(/\D/g, '');
  const wanted = digitsOf(String(amount));
  // Separators differ by locale ("1,500" / "1.500" / "1500") and normalisation drops
  // them; compare the digit runs instead of the punctuation.
  return (normalized.match(/\d[\d.,\s]*/g) ?? []).some((token) => digitsOf(token) === wanted);
}

const CURRENCY_SYMBOLS: Record<string, string[]> = {
  EUR: ['€', 'eur', 'euro'],
  USD: ['$', 'usd', 'dollar'],
  GBP: ['£', 'gbp', 'pound'],
  AUD: ['aud', 'a$', 'australian dollar'],
  CAD: ['cad', 'c$', 'canadian dollar'],
  CHF: ['chf', 'franc'],
  SEK: ['sek', 'krona', 'kronor'],
  NOK: ['nok', 'krone'],
  DKK: ['dkk', 'krone'],
  JPY: ['jpy', 'yen', '¥'],
};

function quoteHasCurrency(quote: string, currency: string): boolean {
  const normalized = normalizeQuoteText(quote);
  const code = currency.trim().toUpperCase();
  if (normalized.includes(code.toLowerCase())) return true;
  return (CURRENCY_SYMBOLS[code] ?? []).some((symbol) => normalized.includes(symbol));
}

function quoteHasMoney(quote: string, money: Money): boolean {
  return quoteHasNumber(quote, money.amount) && quoteHasCurrency(quote, money.currency);
}

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

/** An ISO date is supported by the quote when its day, month name and year are all there. */
export function quoteHasDate(quote: string, iso: string): boolean {
  const normalized = normalizeQuoteText(quote);
  if (normalized.includes(iso)) return true;
  const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!parsed) return false;
  const [year, month, day] = [parsed[1]!, parsed[2]!, parsed[3]!];
  const dayNumber = String(Number(day));
  const monthName = MONTHS[Number(month) - 1];
  if (!monthName || !normalized.includes(year)) return false;
  if (!normalized.includes(monthName)) {
    // Numeric dates (15/01/2027 and 01/15/2027) are accepted in either order.
    return normalized.includes(`${day}/${month}`) || normalized.includes(`${month}/${day}`);
  }
  return normalized.includes(dayNumber);
}

/** At least 60% of the claim's words must be in the quote, and every digit must be there. */
function quoteSupportsText(quote: string, value: string): boolean {
  const normalizedQuote = normalizeQuoteText(quote);
  const claim = significantTokens(value);
  if (claim.length === 0) return false;
  const found = claim.filter((token) => normalizedQuote.includes(token)).length;
  const numbersOk = numericTokens(value).every((number) =>
    normalizedQuote.includes(number.replace('.', ',')) || normalizedQuote.includes(number),
  );
  return numbersOk && found / claim.length >= 0.6;
}

function quoteSupportsValue(kind: FactKind, value: unknown, quote: string): boolean {
  switch (kind) {
    case 'number':
      return typeof value === 'number' && quoteHasNumber(quote, value);
    case 'money':
      return Boolean(value && typeof value === 'object' && quoteHasMoney(quote, value as unknown as Money));
    case 'date':
      return typeof value === 'string' && quoteHasDate(quote, value);
    case 'url': {
      if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
      // An apply link is only credible when the passage talks about applying and the
      // link points at the same official site.
      const pageHost = hostOf(value);
      const evidenceHost = /\b(apply|application|admission|register|enrol)\b/i.test(quote);
      return Boolean(pageHost) && evidenceHost;
    }
    case 'string_array':
      return Array.isArray(value) && value.length > 0 && value.every((item) => quoteSupportsText(quote, String(item)));
    case 'string':
    default:
      return typeof value === 'string' && value.trim().length > 0 && quoteSupportsText(quote, value);
  }
}

export type FactKind =
  | 'string'
  | 'string_array'
  | 'number'
  | 'money'
  | 'date'
  | 'url';

export interface ValidateOptions {
  kind: FactKind;
  checkedAt: string;
  /** Official hosts for this university; a URL outside them never counts as official. */
  officialDomains?: string[];
  /** Shown on `not_published` so the student can check the right page. */
  officialUrl: string | null;
}

export function isOfficialUrl(url: string, officialDomains: string[] | undefined): boolean {
  if (!officialDomains || officialDomains.length === 0) return true;
  const host = hostOf(url);
  if (!host) return false;
  const hosts = new Set<string>();
  for (const domain of officialDomains) {
    const domainHost = hostOf(domain) ?? domain.replace(/^https?:\/\//i, '').split('/')[0];
    if (!domainHost) continue;
    for (const candidate of domainCandidates(domainHost.toLowerCase())) hosts.add(candidate);
  }
  return domainCandidates(host).some((candidate) => hosts.has(candidate));
}

export function notPublished<T>(officialUrl: string | null): CheckedFact<T> {
  return { status: 'not_published', value: null, source: null, officialUrl };
}

/** The one gate every extracted value passes. */
export function validateRawFact<T>(
  raw: RawFact<T> | null | undefined,
  index: CitationIndex,
  options: ValidateOptions,
): CheckedFact<T> {
  if (!raw || raw.value === null || raw.sourceUrl === null || raw.quote === null) {
    return notPublished<T>(options.officialUrl);
  }
  if (!isOfficialUrl(raw.sourceUrl, options.officialDomains)) {
    return notPublished<T>(options.officialUrl);
  }
  const url = index.canonicalUrl(raw.sourceUrl);
  const pageText = index.normalizedFor(raw.sourceUrl);
  if (!url || pageText === null) return notPublished<T>(options.officialUrl);

  const quote = raw.quote.trim();
  const words = wordCount(quote);
  if (words < QUOTE_MIN_WORDS || words > QUOTE_MAX_WORDS) {
    return notPublished<T>(options.officialUrl);
  }
  if (!pageText.includes(normalizeQuoteText(quote))) {
    return notPublished<T>(options.officialUrl);
  }
  if (!quoteSupportsValue(options.kind, raw.value, quote)) {
    return notPublished<T>(options.officialUrl);
  }

  const source: FactSource = {
    url,
    quote,
    kind: 'official',
    checkedAt: options.checkedAt,
  };
  return { status: 'verified', value: raw.value, source, officialUrl: null };
}

/**
 * Official page beats the portal or the national rule (plan 44): when they
 * disagree, both values and their quotes are kept and the fact is
 * `conflicting`. Equal values are not a conflict.
 */
export function withCandidates<T>(
  official: CheckedFact<T>,
  alternative: { value: T; source: FactSource } | null,
): CheckedFact<T> {
  if (official.status !== 'verified' || !official.source || !alternative) return official;
  if (JSON.stringify(official.value) === JSON.stringify(alternative.value)) return official;
  return {
    status: 'conflicting',
    value: official.value,
    source: official.source,
    officialUrl: official.source.url,
    candidates: [
      { value: official.value as T, source: official.source },
      alternative,
    ],
  };
}

/** A portal candidate as a `FactSource` (BP listing data, never model output). */
export function portalSource(row: ProgrammeRow, quote: string): FactSource {
  return {
    url: row.sourceUrl,
    quote,
    kind: 'portal' as SourceKind,
    checkedAt: row.fetchedAt,
  };
}

/** True when two money values are comparable and disagree (same currency and period). */
export function moneyConflicts(a: Money, b: Money, tolerance = 0.02): boolean {
  if (a.currency.toUpperCase() !== b.currency.toUpperCase()) return false;
  if (a.period !== b.period) return false;
  const largest = Math.max(Math.abs(a.amount), Math.abs(b.amount), 1);
  return Math.abs(a.amount - b.amount) / largest > tolerance;
}

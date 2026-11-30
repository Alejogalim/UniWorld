import { describe, expect, test } from 'bun:test';
import type { Money, ProgrammeRow } from '../contracts';
import { CitationIndex } from '../grounding/citationValidator';
import {
  isOfficialUrl,
  portalSource,
  quoteHasDate,
  validateRawFact,
  withCandidates,
} from './checked';
import { DE_FEE_QUOTE, DE_FEES_URL, DE_PROGRAMME_URL, DE_RAW, DE_ROW } from './fixtures';

const CHECKED_AT = '2026-11-30T12:00:00.000Z';
const OFFICIAL = ['tum.de'];

const FEE: Money = { amount: 1500, currency: 'EUR', period: 'semester' };

/** The one gate: a value is Verified only when its quote is on a fetched official page. */
function moneyFact(quote: string, sourceUrl = DE_FEES_URL, amount = 1500, domains: string[] = OFFICIAL) {
  return validateRawFact<Money>(
    { value: { ...FEE, amount }, sourceUrl, quote },
    CitationIndex.fromHits([{ url: DE_FEES_URL, text: `${DE_FEE_QUOTE} The same page lists other costs.` }]),
    { kind: 'money', checkedAt: CHECKED_AT, officialDomains: domains, officialUrl: DE_PROGRAMME_URL },
  );
}

describe('quote gate — a value must be on the fetched page', () => {
  test('an exact quote with its number and currency is verified', () => {
    const fact = moneyFact(DE_FEE_QUOTE);
    expect(fact.status).toBe('verified');
    expect(fact.value).toEqual(FEE);
    expect(fact.source?.url).toBe(DE_FEES_URL);
    expect(fact.source?.quote).toBe(DE_FEE_QUOTE);
    expect(fact.source?.checkedAt).toBe(CHECKED_AT);
  });

  test('a paraphrased quote is not evidence', () => {
    const fact = moneyFact('Non-EU students are charged a tuition fee of 1500 EUR each semester.');
    expect(fact.status).toBe('not_published');
    expect(fact.value).toBeNull();
    expect(fact.officialUrl).toBe(DE_PROGRAMME_URL);
  });

  test('a number the quote does not state is not evidence', () => {
    expect(moneyFact(DE_FEE_QUOTE, DE_FEES_URL, 1900).status).toBe('not_published');
  });

  test('a quote from a third-party page never verifies, even when the text is right', () => {
    const thirdParty = 'https://www.studyineurope.example/tum-fees';
    const fact = validateRawFact<Money>(
      { value: FEE, sourceUrl: thirdParty, quote: DE_FEE_QUOTE },
      CitationIndex.fromHits([{ url: thirdParty, text: DE_FEE_QUOTE }]),
      { kind: 'money', checkedAt: CHECKED_AT, officialDomains: OFFICIAL, officialUrl: DE_PROGRAMME_URL },
    );
    expect(fact.status).toBe('not_published');
  });

  test('a Bachelorsportal page claimed as the official page never verifies', () => {
    const bpPage = 'https://www.bachelorsportal.com/studies/123456/computer-science.html';
    const fact = validateRawFact<Money>(
      { value: FEE, sourceUrl: bpPage, quote: DE_FEE_QUOTE },
      CitationIndex.fromHits([{ url: bpPage, text: DE_FEE_QUOTE }]),
      { kind: 'money', checkedAt: CHECKED_AT, officialDomains: OFFICIAL, officialUrl: DE_PROGRAMME_URL },
    );
    expect(fact.status).toBe('not_published');
  });

  test('no known official domain fails closed', () => {
    expect(isOfficialUrl(DE_FEES_URL, [])).toBe(false);
    expect(isOfficialUrl(DE_FEES_URL, undefined)).toBe(false);
    expect(moneyFact(DE_FEE_QUOTE, DE_FEES_URL, 1500, []).status).toBe('not_published');
  });

  test('the currency must itself be stated, not merely implied by a word', () => {
    const page = 'https://www.tum.de/en/studies/fees';
    const quote = 'Across Europe students pay 1500 per semester for this programme.';
    const fact = validateRawFact<Money>(
      { value: { amount: 1500, currency: 'EUR', period: 'semester' }, sourceUrl: page, quote },
      CitationIndex.fromHits([{ url: page, text: quote }]),
      { kind: 'money', checkedAt: CHECKED_AT, officialDomains: OFFICIAL, officialUrl: DE_PROGRAMME_URL },
    );
    // "Europe" contains "eur" but does not state a currency.
    expect(fact.status).toBe('not_published');
    // The real fee quote states EUR and still verifies.
    expect(moneyFact(DE_FEE_QUOTE).status).toBe('verified');
  });
});

describe('date gate', () => {
  test('the published day, month and year must all be there', () => {
    expect(quoteHasDate('Applications close 15 July 2027.', '2027-07-15')).toBe(true);
    expect(quoteHasDate('Applications close 15 January 2027.', '2027-01-01')).toBe(false);
    expect(quoteHasDate('Applications close 15 January 2027.', '2026-01-15')).toBe(false);
    expect(quoteHasDate('Applications close 1st July 2027.', '2027-07-01')).toBe(true);
  });

  test('a numeric date counts when it is the whole date', () => {
    expect(quoteHasDate('Applications close 15/01/2027.', '2027-01-15')).toBe(true);
    expect(quoteHasDate('Applications close 01/15/2027.', '2027-01-15')).toBe(true);
    expect(quoteHasDate('Applications close 01/15/2027.', '2027-01-01')).toBe(false);
  });

  test('a wrong deadline becomes not_published, not a guess', () => {
    const page = 'https://www.tum.de/en/studies/deadlines';
    const quote = 'Applicants must apply by 15 July 2027 for the winter semester.';
    const index = CitationIndex.fromHits([{ url: page, text: quote }]);
    const options = { kind: 'date' as const, checkedAt: CHECKED_AT, officialDomains: OFFICIAL, officialUrl: DE_PROGRAMME_URL };
    expect(validateRawFact({ value: '2027-07-15', sourceUrl: page, quote }, index, options).status).toBe(
      'verified',
    );
    expect(validateRawFact({ value: '2027-07-01', sourceUrl: page, quote }, index, options).status).toBe(
      'not_published',
    );
  });
});

describe('conflicting facts', () => {
  const ROW = DE_ROW as ProgrammeRow;

  test('the official value wins and both quotes are kept', () => {
    const official = moneyFact(DE_FEE_QUOTE);
    const alternative = { value: { ...FEE, amount: 500 }, source: portalSource(ROW, '€500 per semester') };
    const fact = withCandidates(official, alternative);
    expect(fact.status).toBe('conflicting');
    expect(fact.value).toEqual(FEE);
    expect(fact.candidates).toHaveLength(2);
    expect(fact.candidates?.[0]?.value).toEqual(FEE);
    expect(fact.candidates?.[1]?.value).toEqual({ ...FEE, amount: 500 });
    expect(fact.candidates?.[1]?.source.kind).toBe('portal');
  });

  test('equal values are not a conflict', () => {
    const official = moneyFact(DE_FEE_QUOTE);
    const same = { value: { ...FEE }, source: portalSource(ROW, '€1,500 per semester') };
    expect(withCandidates(official, same).status).toBe('verified');
  });

  test('an unverified official fact never becomes conflicting', () => {
    const unverified = moneyFact(DE_FEE_QUOTE, DE_FEES_URL, 1900);
    const alternative = { value: FEE, source: portalSource(ROW, '€1,500 per semester') };
    expect(withCandidates(unverified, alternative).status).toBe('not_published');
  });

  test('the fixture quotes are all substrings of their recorded pages', () => {
    const overviewQuote = DE_RAW.overview.quote ?? '';
    expect(overviewQuote.length).toBeGreaterThan(0);
    expect(validateRawFact<string>(
      DE_RAW.overview as { value: string; sourceUrl: string | null; quote: string | null },
      CitationIndex.fromHits([
        {
          url: DE_PROGRAMME_URL,
          text: `${overviewQuote} The programme is taught entirely in English.`,
        },
      ]),
      { kind: 'string', checkedAt: CHECKED_AT, officialDomains: OFFICIAL, officialUrl: DE_PROGRAMME_URL },
    ).status).toBe('verified');
  });
});

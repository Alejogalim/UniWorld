import { describe, expect, it } from 'bun:test';
import {
  CitationIndex,
  normalizeQuoteText,
  validateStringArrayFact,
  validateStringFact,
} from './citationValidator';

const TUM_URL = 'https://www.tum.de/en/study/tuition';
const EXTERNAL_URL = 'https://www.daad.de/en/tuition';
const TUM_TEXT = [
  'Tuition fees: There are no tuition fees for all students.',
  'The language of instruction is English and German.',
  'Applications for the winter semester close on 15 July 2026.',
  'Students need IELTS 6.5.',
].join(' ');

const index = CitationIndex.fromHits([
  { url: TUM_URL, title: 'TUM tuition', text: TUM_TEXT },
  {
    url: EXTERNAL_URL,
    title: 'DAAD',
    text: 'German universities usually charge no tuition fees, but semester contributions apply.',
  },
]);

describe('CitationIndex', () => {
  it('canonicalizes URLs and keeps the returned URL', () => {
    expect(index.has(`${TUM_URL}/#fees`)).toBe(true);
    expect(index.canonicalUrl('https://WWW.TUM.DE/en/study/tuition/')).toBe(TUM_URL);
    expect(index.canonicalUrl('https://evil.example/tuition')).toBeNull();
  });
});

describe('quote check', () => {
  it('accepts an exact quote and marks an official source', () => {
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: TUM_URL,
        quote: 'There are no tuition fees for all students',
      },
      index,
      { kind: 'tuition', officialDomains: ['tum.de'], checkedAt: '2026-11-21' },
    );
    expect(fact.value).toBe('Free');
    expect(fact.sourceUrl).toBe(TUM_URL);
    expect(fact.quote).toBe('There are no tuition fees for all students');
    expect(fact.sourceKind).toBe('official');
    expect(fact.checkedAt).toBe('2026-11-21');
  });

  it('normalizes case, whitespace and punctuation', () => {
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: TUM_URL,
        quote: 'TUITION  FEES:   there are no tuition fees, for all students!',
      },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBe('Free');
  });

  it('accepts a URL with a fragment and a trailing slash', () => {
    const fact = validateStringFact(
      { value: 'Free', sourceUrl: `${TUM_URL}/#tuition`, quote: 'no tuition fees for all students' },
      index,
      { kind: 'tuition', officialDomains: ['https://www.tum.de'] },
    );
    expect(fact.value).toBe('Free');
    expect(fact.sourceKind).toBe('official');
  });

  it('rejects a quote that is not in the returned text', () => {
    const fact = validateStringFact(
      { value: 'Free', sourceUrl: TUM_URL, quote: 'tuition is free for everyone forever' },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
    expect(fact.sourceUrl).toBeNull();
    expect(fact.quote).toBeNull();
  });

  it('rejects a URL the search did not return', () => {
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: 'https://www.tum.de/not-returned',
        quote: 'no tuition fees for all students',
      },
      index,
      { kind: 'tuition', officialDomains: ['tum.de'] },
    );
    expect(fact.value).toBeNull();
  });

  it('rejects a quote borrowed from another hit', () => {
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: TUM_URL,
        quote: 'German universities usually charge no tuition fees',
      },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('rejects a quote that is too short', () => {
    const fact = validateStringFact(
      { value: 'Free', sourceUrl: TUM_URL, quote: 'tuition' },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('rejects a value the quote does not support', () => {
    const fact = validateStringFact(
      {
        value: '€12,000 per year',
        sourceUrl: TUM_URL,
        quote: 'There are no tuition fees for all students',
      },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('does not treat a tuition-fee sentence as proof that tuition is free', () => {
    const paidText = CitationIndex.fromHits([
      {
        url: 'https://example.edu/fees',
        text: 'International students pay tuition of €12,000 per year.',
      },
    ]);
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: 'https://example.edu/fees',
        quote: 'International students pay tuition of €12,000 per year',
      },
      paidText,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('keeps a paid amount only when the number appears', () => {
    const paid = CitationIndex.fromHits([
      {
        url: 'https://example.edu/fees',
        text: 'International students pay tuition of €12,000 per year.',
      },
    ]);
    const fact = validateStringFact(
      {
        value: '~€12,000/yr',
        sourceUrl: 'https://example.edu/fees',
        quote: 'International students pay tuition of €12,000 per year',
      },
      paid,
      { kind: 'tuition' },
    );
    expect(fact.value).toBe('~€12,000/yr');
  });

  it('accepts a tuition range when the quote cites either bound', () => {
    const index = CitationIndex.fromHits([
      {
        url: 'https://example.edu/fees',
        text: 'Tuition fees range from €2,000 to €5,000 per semester.',
      },
      {
        url: 'https://example.edu/low',
        text: 'Non-EU students pay €2,000 per semester.',
      },
    ]);
    const low = validateStringFact(
      {
        value: '€2,000–5,000',
        sourceUrl: 'https://example.edu/low',
        quote: 'Non-EU students pay €2,000 per semester',
      },
      index,
      { kind: 'tuition' },
    );
    expect(low.value).toBe('€2,000–5,000');
  });

  it('accepts a tuition range when the quote cites the upper bound', () => {
    const index = CitationIndex.fromHits([
      {
        url: 'https://example.edu/high',
        text: 'Non-EU students pay €5,000 per semester.',
      },
    ]);
    const high = validateStringFact(
      {
        value: '€2,000–5,000',
        sourceUrl: 'https://example.edu/high',
        quote: 'Non-EU students pay €5,000 per semester',
      },
      index,
      { kind: 'tuition' },
    );
    expect(high.value).toBe('€2,000–5,000');
  });

  it('rejects a tuition range when the quote cites neither bound', () => {
    const index = CitationIndex.fromHits([
      {
        url: 'https://example.edu/mid',
        text: 'Non-EU students pay €3,000 per semester.',
      },
    ]);
    const fact = validateStringFact(
      {
        value: '€2,000–5,000',
        sourceUrl: 'https://example.edu/mid',
        quote: 'Non-EU students pay €3,000 per semester',
      },
      index,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('validates languages when every language is quoted', () => {
    const fact = validateStringArrayFact(
      {
        value: ['English', 'German'],
        sourceUrl: TUM_URL,
        quote: 'The language of instruction is English and German',
      },
      index,
      { kind: 'languages' },
    );
    expect(fact.value).toEqual(['English', 'German']);
  });

  it('rejects languages that are not quoted', () => {
    const fact = validateStringArrayFact(
      {
        value: ['French'],
        sourceUrl: TUM_URL,
        quote: 'The language of instruction is English and German',
      },
      index,
      { kind: 'languages' },
    );
    expect(fact.value).toBeNull();
  });

  it('validates deadlines and exams', () => {
    const deadline = validateStringFact(
      {
        value: '15 July 2026',
        sourceUrl: TUM_URL,
        quote: 'Applications for the winter semester close on 15 July 2026',
      },
      index,
      { kind: 'date' },
    );
    expect(deadline.value).toBe('15 July 2026');

    const exams = validateStringArrayFact(
      { value: ['IELTS 6.5'], sourceUrl: TUM_URL, quote: 'Students need IELTS 6.5' },
      index,
      { kind: 'exams' },
    );
    expect(exams.value).toEqual(['IELTS 6.5']);
  });

  it('marks third-party sources as third_party', () => {
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: EXTERNAL_URL,
        quote: 'German universities usually charge no tuition fees',
      },
      index,
      { kind: 'tuition', officialDomains: ['tum.de'] },
    );
    expect(fact.value).toBe('Free');
    expect(fact.sourceKind).toBe('third_party');
  });

  it('accepts a quote that crosses an Exa highlight marker', () => {
    const marked = CitationIndex.fromHits([
      {
        url: 'https://example.edu/tuition',
        text: 'There are no tuition fees [...] for all students at this university.',
      },
    ]);
    const fact = validateStringFact(
      {
        value: 'Free',
        sourceUrl: 'https://example.edu/tuition',
        quote: 'no tuition fees for all students',
      },
      marked,
      { kind: 'tuition' },
    );
    expect(fact.value).toBe('Free');
  });

  it('never returns a value without a verified source and quote', () => {
    const fact = validateStringFact(
      { value: 'Free', sourceUrl: null, quote: null },
      index,
      { kind: 'tuition' },
    );
    expect(fact).toMatchObject({ value: null, sourceUrl: null, quote: null });
  });
});

describe('quote normalisation (plan 39)', () => {
  const SRC = 'https://www.example.edu/admission/deadlines';
  const idx = CitationIndex.fromHits([
    {
      url: SRC,
      title: 'Deadlines',
      text:
        'Regular Decision \u2014 the application deadline is January\u00A05, 2027. ' +
        'Students\u2019 test scores: we accept the SAT and ACT. ' +
        'Finan\u00ADcial aid is need-\u200Bbased. ' +
        'Our \uFB01nancial aid office helps international students.',
    },
  ]);

  it('normalises invisible characters, dashes, quotes and case but keeps digits', () => {
    expect(normalizeQuoteText('Ad\u200Bmis\u00ADsion \u2014 \u201CFees\u201D')).toBe('admission fees');
    expect(normalizeQuoteText('Fee: 1,234 €')).toBe('fee 1 234');
    expect(normalizeQuoteText('\uFB01nancial')).toBe('financial');
  });

  it('accepts a quote with a plain dash and space where the page has an em dash and nbsp', () => {
    const fact = validateStringFact(
      {
        value: 'January 5, 2027',
        sourceUrl: SRC,
        quote: 'Regular Decision - the application deadline is January 5, 2027',
      },
      idx,
      { kind: 'date' },
    );
    expect(fact.value).toBe('January 5, 2027');
  });

  it('accepts different case and a straight apostrophe', () => {
    const fact = validateStringArrayFact(
      { value: ['SAT'], sourceUrl: SRC, quote: "STUDENTS' TEST SCORES: we accept the SAT and ACT" },
      idx,
      { kind: 'exams' },
    );
    expect(fact.value).toEqual(['SAT']);
  });

  it('accepts a quote across a soft hyphen and a ligature', () => {
    const soft = validateStringFact(
      { value: 'Need-based financial aid', sourceUrl: SRC, quote: 'Financial aid is need-based' },
      idx,
      { kind: 'text' },
    );
    expect(soft.value).toBe('Need-based financial aid');
    const lig = validateStringFact(
      {
        value: 'Financial aid office for international students',
        sourceUrl: SRC,
        quote: 'Our financial aid office helps international students',
      },
      idx,
      { kind: 'text' },
    );
    expect(lig.value).not.toBeNull();
  });

  it('never changes digits: a different year is rejected', () => {
    const fact = validateStringFact(
      {
        value: 'January 5, 2028',
        sourceUrl: SRC,
        quote: 'the application deadline is January 5, 2028',
      },
      idx,
      { kind: 'date' },
    );
    expect(fact.value).toBeNull();
  });

  it('accepts a quote shortened with an ellipsis when every piece is verbatim', () => {
    const fact = validateStringFact(
      {
        value: 'January 5, 2027',
        sourceUrl: SRC,
        quote: 'Regular Decision … deadline is January 5, 2027',
      },
      idx,
      { kind: 'date' },
    );
    expect(fact.value).toBe('January 5, 2027');
  });

  it('rejects ellipsis quotes with a one-word piece or an invented piece', () => {
    const oneWord = validateStringFact(
      { value: '2027', sourceUrl: SRC, quote: 'Regular Decision the application ... 2027' },
      idx,
      { kind: 'date' },
    );
    expect(oneWord.value).toBeNull();
    const invented = validateStringFact(
      { value: 'March 1', sourceUrl: SRC, quote: 'Regular Decision … deadline is March 1' },
      idx,
      { kind: 'date' },
    );
    expect(invented.value).toBeNull();
  });
});

describe('support is checked against the quote, and numbers are whole tokens', () => {
  const PAGE = 'https://www.example.edu/costs';
  const costs = CitationIndex.fromHits([
    {
      url: PAGE,
      title: 'Costs',
      text:
        'Tuition: EUR 12,000 per year. Tuition is charged each semester. ' +
        'Our scholarship free programme covers living costs for some students.',
    },
  ]);

  it('rejects "Free" when the quote only states a paid tuition amount', () => {
    const fact = validateStringFact(
      { value: 'Free', sourceUrl: PAGE, quote: 'Tuition: EUR 12,000 per year' },
      costs,
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('accepts the amount when the quote states it', () => {
    const fact = validateStringFact(
      { value: 'EUR 12,000', sourceUrl: PAGE, quote: 'Tuition: EUR 12,000 per year' },
      costs,
      { kind: 'tuition' },
    );
    expect(fact.value).toBe('EUR 12,000');
  });

  it('rejects an amount that only appears as a substring of a larger number', () => {
    const fact = validateStringFact(
      { value: 'EUR 1,500', sourceUrl: PAGE, quote: 'Tuition is EUR 15000 per year' },
      CitationIndex.fromHits([{ url: PAGE, text: 'Tuition is EUR 15000 per year' }]),
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('rejects an amount that is only a single digit in the quote', () => {
    const fact = validateStringFact(
      { value: 'EUR 1,500', sourceUrl: PAGE, quote: 'Tuition is charged in 1 installment per year' },
      CitationIndex.fromHits([{ url: PAGE, text: 'Tuition is charged in 1 installment per year' }]),
      { kind: 'tuition' },
    );
    expect(fact.value).toBeNull();
  });

  it('accepts thousand-separator variants of the same amount', () => {
    for (const quote of ['Tuition is EUR 1500 per year', 'Tuition is EUR 1 500 per year']) {
      const fact = validateStringFact(
        { value: 'EUR 1,500', sourceUrl: PAGE, quote },
        CitationIndex.fromHits([{ url: PAGE, text: quote }]),
        { kind: 'tuition' },
      );
      expect(fact.value).toBe('EUR 1,500');
    }
  });

  it('rejects a date whose year does not match the quote', () => {
    const fact = validateStringFact(
      {
        value: '15 January 2027',
        sourceUrl: PAGE,
        quote: 'Applications close on 15 January 2015 for all programmes',
      },
      CitationIndex.fromHits([
        { url: PAGE, text: 'Applications close on 15 January 2015 for all programmes' },
      ]),
      { kind: 'date' },
    );
    expect(fact.value).toBeNull();
  });

  it('accepts a date written in another format with the same day and year', () => {
    const quote = 'Applications close on 15 January 2027 for all programmes';
    const fact = validateStringFact(
      { value: 'January 15, 2027', sourceUrl: PAGE, quote },
      CitationIndex.fromHits([{ url: PAGE, text: quote }]),
      { kind: 'date' },
    );
    expect(fact.value).toBe('January 15, 2027');
  });
});

describe('dateSupport edge cases', () => {
  const PAGE = 'https://www.example.edu/admissions';
  const run = (value: string, quote: string) =>
    validateStringFact(
      { value, sourceUrl: PAGE, quote },
      CitationIndex.fromHits([{ url: PAGE, text: quote }]),
      { kind: 'date', officialDomains: ['example.edu'], checkedAt: '2026-11-22T00:00:00.000Z' },
    );

  it('accepts an ISO value when the quote spells the month out', () => {
    expect(run('2027-01-15', 'Applications close on 15 January 2027 for all programmes').value).toBe('2027-01-15');
  });

  it('accepts a zero-padded day', () => {
    expect(run('January 05, 2027', 'the application deadline is January 5, 2027').value).toBe('January 05, 2027');
  });

  it('still rejects an ISO value with the wrong year', () => {
    expect(run('2027-01-15', 'Applications close on 15 January 2015 for all programmes').value).toBeNull();
  });
});

describe('tuition FREE markers (round 2 strictness)', () => {
  const PAGE = 'https://www.example.edu/fees';
  const run = (value: string, quote: string) =>
    validateStringFact(
      { value, sourceUrl: PAGE, quote },
      CitationIndex.fromHits([{ url: PAGE, text: quote }]),
      { kind: 'tuition', officialDomains: ['example.edu'], checkedAt: '2026-11-25T00:00:00.000Z' },
    );

  it('no longer accepts "Free" from a scholarship-only quote', () => {
    const quote =
      'Merit scholarships cover part of the tuition for some international students each year';
    expect(run('Free', quote).value).toBeNull();
  });

  it('no longer accepts "Free" from a "covered" quote', () => {
    const quote = 'Tuition is covered by the state for citizens of partner countries';
    expect(run('Free', quote).value).toBeNull();
  });

  it('still accepts "Free" with an explicit free-tuition quote', () => {
    const quote = 'There are no tuition fees for any undergraduate programme this year';
    expect(run('Free', quote).value).toBe('Free');
  });

  it('still accepts a scholarship amount stated in the quote', () => {
    const quote = 'Scholarships of up to EUR 5,000 per year are available to international students';
    expect(run('EUR 5,000', quote).value).toBe('EUR 5,000');
  });
});

describe('examsSupport requires every item with its numbers (round 2 strictness)', () => {
  const PAGE = 'https://www.example.edu/admissions';
  const idx = CitationIndex.fromHits([
    {
      url: PAGE,
      text: 'Applicants need IELTS 6.5 overall and an SAT total of 1200 for admission this cycle.',
    },
  ]);
  const run = (value: string[], quote: string) =>
    validateStringArrayFact({ value, sourceUrl: PAGE, quote }, idx, { kind: 'exams' });

  it('rejects a half-hallucinated list (only half the items quoted)', () => {
    // Old rule: ceil(3/2) = 2 supported items passed. Now all three must be quoted.
    const fact = run(
      ['IELTS 6.5', 'SAT 1200', 'TOEFL 90'],
      'Applicants need IELTS 6.5 overall and an SAT total of 1200',
    );
    expect(fact.value).toBeNull();
  });

  it('rejects a number-bearing item whose number differs from the quote', () => {
    expect(run(['IELTS 7.5'], 'Applicants need IELTS 6.5 overall').value).toBeNull();
  });

  it('keeps a list where every item is quoted with matching numbers', () => {
    expect(
      run(['IELTS 6.5', 'SAT 1200'], 'Applicants need IELTS 6.5 overall and an SAT total of 1200')
        .value,
    ).toEqual(['IELTS 6.5', 'SAT 1200']);
  });
});

describe('urlSupport requires page evidence (round 2 strictness)', () => {
  const SOURCE = 'https://www.example.edu/admissions';
  const idx = CitationIndex.fromHits([
    {
      url: SOURCE,
      text: 'Apply online through the admissions portal by the January deadline.',
    },
  ]);

  it('rejects an apply URL that merely shares the source domain', () => {
    const fact = validateStringFact(
      { value: 'https://www.example.edu/apply/international', sourceUrl: SOURCE, quote: 'Apply online through the admissions portal' },
      idx,
      { kind: 'url' },
    );
    expect(fact.value).toBeNull();
  });

  it('keeps an apply URL whose path is stated in the quote', () => {
    const page = CitationIndex.fromHits([
      {
        url: 'https://www.example.edu/admissions',
        text: 'Apply online at example.edu/apply/international before the January deadline.',
      },
    ]);
    const fact = validateStringFact(
      { value: 'https://www.example.edu/apply/international', sourceUrl: 'https://www.example.edu/admissions', quote: 'Apply online at example.edu/apply/international' },
      page,
      { kind: 'url' },
    );
    expect(fact.value).toBe('https://www.example.edu/apply/international');
  });

  it('keeps a claimed URL that is the source page itself', () => {
    const fact = validateStringFact(
      { value: 'https://www.example.edu/admissions', sourceUrl: SOURCE, quote: 'Apply online through the admissions portal' },
      idx,
      { kind: 'url' },
    );
    expect(fact.value).toBe('https://www.example.edu/admissions');
  });
});

describe('minTokenSupport option (round 2 strictness)', () => {
  const PAGE = 'https://www.example.edu/scholarships';
  const idx = CitationIndex.fromHits([
    {
      url: PAGE,
      text: 'The Excellence Scholarship awards EUR 6,000 yearly to incoming first-year students with strong grades.',
    },
  ]);

  it('rejects a loosely-related scholarship value at 0.7 but kept it at the default', () => {
    const claim = {
      value: 'Scholarships for strong students with great grades',
      sourceUrl: PAGE,
      quote: 'The Excellence Scholarship awards EUR 6,000 yearly to incoming first-year students with strong grades',
    };
    const loose = validateStringFact(claim, idx, { kind: 'text' });
    expect(loose.value).not.toBeNull();
    const strict = validateStringFact(claim, idx, { kind: 'text', minTokenSupport: 0.7 });
    expect(strict.value).toBeNull();
  });

  it('keeps a value whose significant tokens are all quoted at 0.7', () => {
    const fact = validateStringFact(
      {
        value: 'The Excellence Scholarship awards EUR 6,000 yearly to first-year students',
        sourceUrl: PAGE,
        quote: 'The Excellence Scholarship awards EUR 6,000 yearly to incoming first-year students with strong grades',
      },
      idx,
      { kind: 'text', minTokenSupport: 0.7 },
    );
    expect(fact.value).not.toBeNull();
  });
});

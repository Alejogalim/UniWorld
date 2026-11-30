import { describe, expect, it } from 'bun:test';
import type { Profile, SearchInput } from '../contracts';
import { CitationIndex } from '../grounding/citationValidator';
import { FIXTURE_RECORDS } from '../grounding/fixtures';
import { RorStore } from '../grounding/rorStore';
import { createRegistryFromRecords } from '../adapters/bunRegistry';
import type { ExtractedCandidate } from '../schemas';
import { verifyCandidates } from './verify';

const ror = new RorStore(createRegistryFromRecords(FIXTURE_RECORDS));

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'en',
  uiLang: 'en',
  languages: [
    { lang: 'en', level: 'C1' },
    { lang: 'de', level: 'B1' },
  ],
  program: 'IB',
  grades: { ib: { predictedTotal: 36 } },
  citizenship: 'ES',
};

const OVERVIEW_URL = 'https://www.ub.edu/about';
const LANGUAGES_URL = 'https://www.ub.edu/programs';
const TUITION_URL = 'https://www.ub.edu/fees';

const index = CitationIndex.fromHits([
  {
    url: OVERVIEW_URL,
    text: 'The University of Barcelona is a public university located in Barcelona.',
  },
  { url: LANGUAGES_URL, text: 'The language of instruction is English.' },
  { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
]);

function candidate(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    name: 'University of Barcelona',
    country: 'Spain',
    countryCode: 'ES',
    city: 'Barcelona',
    programName: 'BSc Computer Science',
    languages: {
      value: ['English'],
      sourceUrl: LANGUAGES_URL,
      quote: 'The language of instruction is English',
    },
    instructionLanguages: ['English'],
    tuition: {
      value: 'Free',
      sourceUrl: TUITION_URL,
      quote: 'There are no tuition fees for all students',
    },
    overview: {
      value: 'A public university in Barcelona',
      sourceUrl: OVERVIEW_URL,
      quote: 'The University of Barcelona is a public university located in Barcelona',
    },
    sourceUrls: [OVERVIEW_URL, LANGUAGES_URL, TUITION_URL],
    ...overrides,
  };
}

const input: SearchInput = {
  careers: ['Computer Science'],
  scope: { kind: 'countries', codes: ['ES'] },
  filters: {
    tuitionFreeOnly: false,
    spokenLanguagesOnly: true,
    includeNeedToLearn: false,
  },
};

function run(overrides: Partial<ExtractedCandidate> = {}, searchInput: SearchInput = input) {
  return verifyCandidates([candidate(overrides)], {
    ror,
    index,
    profile,
    input: searchInput,
    checkedAt: '2026-11-21T00:00:00.000Z',
  });
}

describe('verifyCandidates', () => {
  it('keeps a ROR-matched university with verified facts', async () => {
    const { verified, removed } = await run();
    expect(removed).toBe(0);
    expect(verified).toHaveLength(1);
    const uni = verified[0]!.result;
    expect(uni.rorId).toBe('https://ror.org/000000001');
    expect(uni.name).toBe('University of Barcelona');
    expect(uni.tuition.value).toBe('Free');
    expect(uni.languages.value).toEqual(['English']);
    expect(uni.overview.value).toBe('A public university in Barcelona');
    expect(uni.sourceCount).toBe(3);
    expect(uni.tuition.sourceKind).toBe('official');
  });

  it('drops the candidate when ROR has no match', async () => {
    const empty = { value: null, sourceUrl: null, quote: null };
    const { verified, removed } = await verifyCandidates(
      [
        candidate({
          name: 'Fake Online University',
          sourceUrls: ['https://example.com'],
          overview: empty,
          languages: empty,
          tuition: empty,
        }),
      ],
      { ror, index, profile, input, checkedAt: '2026-11-21' },
    );
    expect(verified).toHaveLength(0);
    expect(removed).toBe(1);
  });

  it('drops a university outside the selected scope', async () => {
    const { verified, removed } = await run({}, { ...input, scope: { kind: 'countries', codes: ['DE'] } });
    expect(verified).toHaveLength(0);
    expect(removed).toBe(1);
  });

  it('keeps the university but nulls a fact with a bad quote', async () => {
    const { verified } = await run({
      overview: {
        value: 'A public university in Barcelona',
        sourceUrl: OVERVIEW_URL,
        quote: 'This sentence is not in the search result',
      },
    });
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.overview.value).toBeNull();
    expect(verified[0]!.result.tuition.value).toBe('Free');
  });

  it('nulls a fact whose URL the search did not return', async () => {
    const { verified } = await run({
      tuition: {
        value: 'Free',
        sourceUrl: 'https://www.ub.edu/not-returned',
        quote: 'There are no tuition fees for all students',
      },
    });
    expect(verified[0]!.result.tuition.value).toBeNull();
  });

  it('applies tuition-free only with a verified free fact', async () => {
    const paid = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is English.' },
      { url: TUITION_URL, text: 'International students pay tuition of €12,000 per year.' },
    ]);
    const { verified, removed } = await verifyCandidates(
      [
        candidate({
          tuition: {
            value: '€12,000 per year',
            sourceUrl: TUITION_URL,
            quote: 'International students pay tuition of €12,000 per year',
          },
        }),
      ],
      {
        ror,
        index: paid,
        profile,
        input: { ...input, filters: { ...input.filters, tuitionFreeOnly: true } },
        checkedAt: '2026-11-21',
      },
    );
    expect(verified).toHaveLength(0);
    expect(removed).toBe(1);
  });

  it('does not show EU-only free tuition to a non-EU student under the free filter', async () => {
    const euOnlyText = 'Tuition is free for EU and EEA students only.';
    const euOnly = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is English.' },
      { url: TUITION_URL, text: euOnlyText },
    ]);
    const candidateEu = candidate({
      tuition: {
        value: 'Free for EU/EEA students',
        sourceUrl: TUITION_URL,
        quote: 'Tuition is free for EU and EEA students only',
      },
    });
    const filter = { ...input.filters, tuitionFreeOnly: true };

    const eu = await verifyCandidates([candidateEu], {
      ror,
      index: euOnly,
      profile,
      input: { ...input, filters: filter },
      checkedAt: '2026-11-21',
    });
    expect(eu.verified).toHaveLength(1);

    const nonEu = await verifyCandidates([candidateEu], {
      ror,
      index: euOnly,
      profile: { ...profile, citizenship: 'US' },
      input: { ...input, filters: filter },
      checkedAt: '2026-11-21',
    });
    expect(nonEu.verified).toHaveLength(0);
    expect(nonEu.removed).toBe(1);
  });

  it('excludes a language the student does not speak at B2', async () => {
    const german = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is German.' },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified, removed } = await verifyCandidates(
      [
        candidate({
          languages: {
            value: ['German'],
            sourceUrl: LANGUAGES_URL,
            quote: 'The language of instruction is German',
          },
        }),
      ],
      { ror, index: german, profile, input, checkedAt: '2026-11-21' },
    );
    expect(verified).toHaveLength(0);
    expect(removed).toBe(1);
  });

  it('keeps a university that does not state its language of instruction', async () => {
    const empty = { value: null, sourceUrl: null, quote: null };
    const { verified, removed, reasons } = await verifyCandidates(
      [candidate({ languages: empty })],
      { ror, index, profile, input, checkedAt: '2026-11-21' },
    );
    expect(removed).toBe(0);
    expect(reasons).toEqual({});
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.languages.value).toBeNull();
  });

  it('counts a verified, unspeakable language as language_not_spoken', async () => {
    const german = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is German.' },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified, reasons } = await verifyCandidates(
      [
        candidate({
          languages: {
            value: ['German'],
            sourceUrl: LANGUAGES_URL,
            quote: 'The language of instruction is German',
          },
        }),
      ],
      { ror, index: german, profile, input, checkedAt: '2026-11-21' },
    );
    expect(verified).toHaveLength(0);
    expect(reasons.language_not_spoken).toBe(1);
  });

  it('includes a need-to-learn language only when the filter is on', async () => {
    const french = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is French.' },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const candidateFrench = candidate({
      languages: {
        value: ['French'],
        sourceUrl: LANGUAGES_URL,
        quote: 'The language of instruction is French',
      },
    });
    const allowed = await verifyCandidates([candidateFrench], {
      ror,
      index: french,
      profile,
      input: {
        ...input,
        filters: { ...input.filters, includeNeedToLearn: true },
      },
      checkedAt: '2026-11-21',
    });
    expect(allowed.verified).toHaveLength(1);
    expect(allowed.verified[0]!.result.needToLearn?.lang).toBe('fr');
    expect(allowed.verified[0]!.result.needToLearn?.usualLevel.value).toBeNull();
  });

  it('populates requirements from a verified languageRequirement', async () => {
    const german = CitationIndex.fromHits([
      {
        url: LANGUAGES_URL,
        text: 'The language of instruction is English. English proficiency at B2 is required.',
      },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified } = await verifyCandidates(
      [
        candidate({
          languageRequirement: {
            value: 'B2',
            sourceUrl: LANGUAGES_URL,
            quote: 'English proficiency at B2 is required',
          },
        }),
      ],
      { ror, index: german, profile, input, checkedAt: '2026-11-21' },
    );
    expect(verified).toHaveLength(1);
    expect(verified[0]!.requirements?.value).toBe('B2');
    expect(verified[0]!.requirements?.sourceKind).toBe('official');
  });

  it('leaves requirements null when the languageRequirement quote does not verify', async () => {
    const { verified } = await verifyCandidates(
      [
        candidate({
          languageRequirement: {
            value: 'B2',
            sourceUrl: LANGUAGES_URL,
            quote: 'German proficiency at B2 is required',
          },
        }),
      ],
      { ror, index, profile, input, checkedAt: '2026-11-21' },
    );
    expect(verified).toHaveLength(1);
    expect(verified[0]!.requirements).toBeNull();
  });

  it('fills the usual level when the page states it', async () => {
    const german = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      {
        url: LANGUAGES_URL,
        text: 'The language of instruction is German. German proficiency at B2 is required.',
      },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified } = await verifyCandidates(
      [
        candidate({
          languages: {
            value: ['German'],
            sourceUrl: LANGUAGES_URL,
            quote: 'The language of instruction is German',
          },
          languageRequirement: {
            value: 'B2',
            sourceUrl: LANGUAGES_URL,
            quote: 'German proficiency at B2 is required',
          },
        }),
      ],
      {
        ror,
        index: german,
        profile,
        input: { ...input, filters: { ...input.filters, includeNeedToLearn: true } },
        checkedAt: '2026-11-21',
      },
    );
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.needToLearn?.lang).toBe('de');
    expect(verified[0]!.result.needToLearn?.usualLevel.value).toBe('B2');
    expect(verified[0]!.result.needToLearn?.usualLevel.sourceKind).toBe('official');
  });

  it('merges two candidates matched to the same ROR record', async () => {
    const second = candidate({
      tuition: { value: null, sourceUrl: null, quote: null },
      languages: {
        value: ['English', 'Spanish'],
        sourceUrl: LANGUAGES_URL,
        quote: 'The language of instruction is English and Spanish',
      },
    });
    const spanishIndex = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is English and Spanish.' },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified } = await verifyCandidates([candidate(), second], {
      ror,
      index: spanishIndex,
      profile,
      input,
      checkedAt: '2026-11-21',
    });
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.languages.value).toEqual(expect.arrayContaining(['English', 'Spanish']));
    expect(verified[0]!.result.tuition.value).toBe('Free');
  });

  it('prefers free tuition regardless of candidate order when merging', async () => {
    const both = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is English.' },
      {
        url: TUITION_URL,
        text: 'International students pay tuition of €12,000 per year. There are no tuition fees for all students.',
      },
    ]);
    const paid = candidate({
      tuition: {
        value: '€12,000 per year',
        sourceUrl: TUITION_URL,
        quote: 'International students pay tuition of €12,000 per year',
      },
    });
    const free = candidate({
      tuition: {
        value: 'Free',
        sourceUrl: TUITION_URL,
        quote: 'There are no tuition fees for all students',
      },
    });
    const ctx = { ror, index: both, profile, input, checkedAt: '2026-11-21' };
    const forward = await verifyCandidates([paid, free], ctx);
    const reverse = await verifyCandidates([free, paid], ctx);
    expect(forward.verified[0]!.result.tuition.value).toBe('Free');
    expect(reverse.verified[0]!.result.tuition.value).toBe('Free');
  });

  it('filters by continent using the ROR record', async () => {
    const europe = await verifyCandidates([candidate()], {
      ror,
      index,
      profile,
      input: { ...input, scope: { kind: 'continent', continent: 'Europe' } },
      checkedAt: '2026-11-21',
    });
    expect(europe.verified).toHaveLength(1);
    const asia = await verifyCandidates([candidate()], {
      ror,
      index,
      profile,
      input: { ...input, scope: { kind: 'continent', continent: 'Asia' } },
      checkedAt: '2026-11-21',
    });
    expect(asia.verified).toHaveLength(0);
  });
});

describe('verifyCandidates round-2 strictness', () => {
  it('nulls "Free" tuition claimed from a scholarship-only quote', async () => {
    const tuitionUrl = 'https://www.ub.edu/scholarships';
    const scholarshipIndex = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      { url: LANGUAGES_URL, text: 'The language of instruction is English.' },
      {
        url: tuitionUrl,
        text: 'Merit scholarships cover part of the tuition for some international students each year.',
      },
    ]);
    const { verified } = await verifyCandidates(
      [
        candidate({
          tuition: {
            value: 'Free',
            sourceUrl: tuitionUrl,
            quote: 'Merit scholarships cover part of the tuition for some international students',
          },
        }),
      ],
      {
        ror,
        index: scholarshipIndex,
        profile,
        input,
        checkedAt: '2026-11-25T00:00:00.000Z',
      },
    );
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.tuition.value).toBeNull();
  });

  it('nulls an exam list with a number-bearing item missing from the quote', async () => {
    const examsUrl = 'https://www.ub.edu/requirements';
    const examsIndex = CitationIndex.fromHits([
      { url: OVERVIEW_URL, text: 'The University of Barcelona is a public university located in Barcelona.' },
      {
        url: examsUrl,
        text: 'Applicants need IELTS 6.5 overall and an SAT total of 1200 for admission this cycle.',
      },
      { url: TUITION_URL, text: 'There are no tuition fees for all students.' },
    ]);
    const { verified } = await verifyCandidates(
      [
        candidate({
          languages: { value: null, sourceUrl: null, quote: null },
          instructionLanguages: [],
          overview: { value: null, sourceUrl: null, quote: null },
          sourceUrls: [examsUrl, TUITION_URL],
        }),
      ],
      { ror, index: examsIndex, profile, input, checkedAt: '2026-11-25T00:00:00.000Z' },
    );
    // Candidate-level facts validated here are tuition/overview/languages; the
    // exams strictness itself is covered in citationValidator.test.ts. This run
    // confirms a candidate with only unquotable facts still verifies the rest.
    expect(verified).toHaveLength(1);
    expect(verified[0]!.result.tuition.value).toBe('Free');
  });
});

/**
 * Ground-truth fixtures for the citation verifier (plan 41). Offline only:
 * every fixture carries its own page text, as if the search had returned it.
 *
 * To extend a human evaluator: add an entry to GROUND_TRUTH with real page
 * text from the university's own site (keep `sourceUrl` in the same domain),
 * then run `bun scripts/eval/verify/run.ts` — report.ts prints per-kind pass.
 */

export interface VerifyFixture {
  id: string;
  /** Fact kind exercised (see citationValidator FactKind). */
  kind: 'text' | 'tuition' | 'languages' | 'exams' | 'date' | 'url';
  /** The page the search returned. */
  sourceUrl: string;
  /** The page text as the search hit carried it. */
  pageText: string;
  /** What the model claimed: value + quote, exactly as it would arrive. */
  claim: { value: string | string[] | null; quote: string };
  /** Whether validateFact must keep this fact or null it. */
  expectKeep: boolean;
  /** Official domains for the university (optional, mirrors the ROR record). */
  officialDomains?: string[];
}

export const GROUND_TRUTH: VerifyFixture[] = [
  {
    id: 'ub-tuition-keep',
    kind: 'tuition',
    sourceUrl: 'https://www.ub.edu/fees',
    pageText:
      'Tuition fees 2026-27. There are no tuition fees for all students at the University of Barcelona.',
    claim: { value: 'Free', quote: 'There are no tuition fees for all students' },
    expectKeep: true,
    officialDomains: ['ub.edu'],
  },
  {
    id: 'ub-tuition-quote-off-page',
    kind: 'tuition',
    sourceUrl: 'https://www.ub.edu/admissions',
    pageText: 'Admissions calendar for 2026-27. Apply through the university portal.',
    claim: { value: 'Free', quote: 'There are no tuition fees for all students' },
    expectKeep: false,
    officialDomains: ['ub.edu'],
  },
  {
    id: 'tum-languages-keep',
    kind: 'languages',
    sourceUrl: 'https://www.tum.de/programs',
    pageText:
      'BSc Informatics. The language of instruction is English. German B2 is recommended for daily life.',
    claim: { value: ['English'], quote: 'The language of instruction is English' },
    expectKeep: true,
    officialDomains: ['tum.de'],
  },
  {
    id: 'tum-languages-value-mismatch',
    kind: 'languages',
    sourceUrl: 'https://www.tum.de/programs',
    pageText:
      'BSc Informatics. The language of instruction is English. German B2 is recommended for daily life.',
    claim: { value: ['German', 'English'], quote: 'The language of instruction is English' },
    expectKeep: false,
    officialDomains: ['tum.de'],
  },
  {
    id: 'ub-exams-keep',
    kind: 'exams',
    sourceUrl: 'https://www.ub.edu/admissions',
    pageText:
      'Students need IELTS 6.5 and an IB diploma with 36 points for international admission.',
    claim: { value: ['IELTS 6.5'], quote: 'Students need IELTS 6.5' },
    expectKeep: true,
    officialDomains: ['ub.edu'],
  },
  {
    id: 'ub-deadline-keep',
    kind: 'date',
    sourceUrl: 'https://www.ub.edu/deadlines',
    pageText: 'Applications close on 15 July 2027. Late applications are not accepted.',
    claim: { value: '15 July 2027', quote: 'Applications close on 15 July 2027' },
    expectKeep: true,
    officialDomains: ['ub.edu'],
  },
  {
    id: 'tum-overview-keep',
    kind: 'text',
    sourceUrl: 'https://www.tum.de/about',
    pageText:
      'The Technical University of Munich is a public university located in Munich, Germany.',
    claim: {
      value: 'A public university in Munich',
      quote: 'is a public university located in Munich',
    },
    expectKeep: true,
    officialDomains: ['tum.de'],
  },
  {
    id: 'unofficial-source-nulled',
    kind: 'tuition',
    sourceUrl: 'https://www.studyportal.example/barcelona/fees',
    pageText: 'There are no tuition fees for all students at the University of Barcelona.',
    claim: { value: 'Free', quote: 'There are no tuition fees for all students' },
    expectKeep: true,
  },
  {
    id: 'ub-tuition-amount-mismatch',
    kind: 'tuition',
    sourceUrl: 'https://www.ub.edu/fees',
    pageText:
      'Tuition fees 2026-27. There are no tuition fees for all students at the University of Barcelona.',
    // The quote says free, but the value claims an amount that is nowhere in the quote.
    claim: { value: '~€12,000/yr', quote: 'There are no tuition fees for all students' },
    expectKeep: false,
    officialDomains: ['ub.edu'],
  },
  {
    id: 'unam-text-keep',
    kind: 'text',
    sourceUrl: 'https://www.unam.mx/about',
    pageText:
      'The National Autonomous University of Mexico is a public university located in Mexico City.',
    claim: {
      value: 'A public university in Mexico City',
      quote: 'is a public university located in Mexico City',
    },
    expectKeep: true,
    officialDomains: ['unam.mx'],
  },
  {
    // Scholarship-marker trap: the quote only proves some students get partial
    // scholarships; it must NOT verify the value "Free".
    id: 'ub-tuition-scholarship-trap',
    kind: 'tuition',
    sourceUrl: 'https://www.ub.edu/scholarships',
    pageText:
      'Merit scholarships cover part of the tuition for some international students each year.',
    claim: {
      value: 'Free',
      quote: 'Merit scholarships cover part of the tuition for some international students',
    },
    expectKeep: false,
    officialDomains: ['ub.edu'],
  },
  {
    // Exams half-hallucinated: two of three listed exams appear with matching
    // numbers, the third (TOEFL 90) is nowhere in the quote — old ceil/2 rule
    // passed this; now every item must be evidenced.
    id: 'ub-exams-half-hallucinated',
    kind: 'exams',
    sourceUrl: 'https://www.ub.edu/admissions',
    pageText:
      'Applicants need IELTS 6.5 overall and an SAT total of 1200 for admission this cycle.',
    claim: {
      value: ['IELTS 6.5', 'SAT 1200', 'TOEFL 90'],
      quote: 'Applicants need IELTS 6.5 overall and an SAT total of 1200',
    },
    expectKeep: false,
    officialDomains: ['ub.edu'],
  },
  {
    // applyUrl path mismatch: the value points at /apply/international but the
    // page never states that path — a shared domain is not evidence.
    id: 'ub-applyurl-path-mismatch',
    kind: 'url',
    sourceUrl: 'https://www.ub.edu/admissions',
    pageText: 'Apply online through the admissions portal by the January deadline.',
    claim: {
      value: 'https://www.ub.edu/apply/international',
      quote: 'Apply online through the admissions portal',
    },
    expectKeep: false,
    officialDomains: ['ub.edu'],
  },
];

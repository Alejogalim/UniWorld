/**
 * Recorded page text and listing rows for the programme detail tests: one
 * Bachelorsportal row (Germany, CS), one Parcoursup row (France) and one CRICOS
 * row (Australia). Every quote below is an exact substring of its page text.
 */
import type { ProgrammeRow } from '../contracts';
import type { SearchHit } from '../ai/types';
import type { RawDetailExtraction } from './extraction';

export const DE_PROGRAMME_URL =
  'https://www.tum.de/en/studies/degree-programs/detail/computer-science-bachelor';
export const DE_FEES_URL = 'https://www.tum.de/en/studies/fees';
export const FR_PROGRAMME_URL = 'https://www.univ-nantes.fr/formations/licence-informatique';
export const AU_PROGRAMME_URL =
  'https://study.unimelb.edu.au/find/courses/undergraduate/bachelor-of-information-technology';

export const DE_OVERVIEW_QUOTE =
  'The Bachelor of Science in Computer Science teaches the mathematical and practical foundations of computing.';
export const DE_FEE_QUOTE = 'Non-EU students pay a tuition fee of 1,500 EUR per semester.';
export const DE_HOME_FEE_QUOTE = 'German nationals pay no tuition fee (0 EUR per semester).';
export const DE_DEADLINE_QUOTE = 'The application deadline for the winter semester 2027 is 15 July 2027.';
export const DE_IB_QUOTE =
  'Applicants with the International Baccalaureate need at least 36 points, including Mathematics at Higher Level.';
export const DE_IELTS_QUOTE = 'IELTS: an overall band of 6.5 is required for English-taught programmes.';
export const DE_ROUTE_QUOTE = 'Applications are submitted through uni-assist.';
export const DE_APPLY_QUOTE = 'You can apply online through the TUM application portal.';
export const DE_DURATION_QUOTE = 'The programme lasts 36 months.';
export const DE_LANGUAGE_QUOTE = 'The programme is taught entirely in English.';
export const DE_START_QUOTE = 'Programmes start in October 2027.';

export const DE_PAGES: SearchHit[] = [
  {
    url: DE_PROGRAMME_URL,
    title: 'Computer Science B.Sc. — TUM',
    text: [
      DE_OVERVIEW_QUOTE,
      DE_DEADLINE_QUOTE,
      DE_IB_QUOTE,
      DE_IELTS_QUOTE,
      DE_ROUTE_QUOTE,
      DE_APPLY_QUOTE,
      DE_DURATION_QUOTE,
      DE_LANGUAGE_QUOTE,
      DE_START_QUOTE,
      'The campus is in Garching near Munich.',
    ].join(' '),
  },
  {
    url: DE_FEES_URL,
    title: 'Tuition fees — TUM',
    text: [DE_FEE_QUOTE, DE_HOME_FEE_QUOTE, 'Semester contribution 85 EUR per semester.'].join(' '),
  },
];

export const FR_FEE_QUOTE = 'The annual tuition fee for this licence is 178 EUR per year.';
export const FR_DEADLINE_QUOTE = 'Applications through Parcoursup close on 20 January 2027.';
export const FR_REQUIREMENT_QUOTE =
  'The Baccalauréat général with a strong mathematical background is the usual entry qualification.';
export const FR_SCHOLARSHIP_QUOTE =
  'Bourses sur critères sociaux are available to eligible students.';
export const FR_ROUTE_QUOTE = 'Applications are made through Parcoursup.';
export const FR_OVERVIEW_QUOTE =
  'La licence Informatique forme aux fondamentaux de l’informatique et de la programmation.';

export const FR_PAGES: SearchHit[] = [
  {
    url: FR_PROGRAMME_URL,
    title: 'Licence Informatique — Université de Nantes',
    text: [
      FR_OVERVIEW_QUOTE,
      FR_FEE_QUOTE,
      FR_DEADLINE_QUOTE,
      FR_REQUIREMENT_QUOTE,
      FR_SCHOLARSHIP_QUOTE,
      FR_ROUTE_QUOTE,
    ].join(' '),
  },
];

export const AU_FEE_QUOTE = 'International students pay a tuition fee of 52,000 AUD per year.';
export const AU_HOME_FEE_QUOTE = 'Domestic students pay a tuition fee of 9,000 AUD per year.';
export const AU_DEADLINE_QUOTE =
  'International applications for Semester 1 2027 close on 31 October 2026.';
export const AU_IB_QUOTE =
  'Students with the International Baccalaureate require a minimum of 31 points.';
export const AU_IELTS_QUOTE = 'IELTS 6.5 overall with no band less than 6.0.';
export const AU_SCHOLARSHIP_QUOTE = 'The Melbourne International Undergraduate Scholarship is available.';
export const AU_OVERVIEW_QUOTE =
  'The Bachelor of Information Technology combines computing, software and information systems.';

export const AU_PAGES: SearchHit[] = [
  {
    url: AU_PROGRAMME_URL,
    title: 'Bachelor of Information Technology — University of Melbourne',
    text: [
      AU_OVERVIEW_QUOTE,
      AU_FEE_QUOTE,
      AU_HOME_FEE_QUOTE,
      AU_DEADLINE_QUOTE,
      AU_IB_QUOTE,
      AU_IELTS_QUOTE,
      AU_SCHOLARSHIP_QUOTE,
      'The standard duration is three years full time.',
    ].join(' '),
  },
];

export const DE_ROW: ProgrammeRow = {
  source: 'bachelorsportal',
  sourceKey: '123456',
  sourceUrl: 'https://www.bachelorsportal.com/studies/123456/computer-science.html',
  title: 'Computer Science',
  degree: 'B.Sc.',
  university: { name: 'Technical University of Munich', website: 'https://www.tum.de' },
  countryCode: 'DE',
  city: 'Munich',
  fields: ['Computer Science'],
  tuition: { amount: 500, currency: 'EUR', period: 'semester', asShown: '€500 per semester' },
  durationMonths: 36,
  languages: ['en'],
  startDates: ['October 2027'],
  fetchedAt: '2026-11-30T10:00:00.000Z',
};

export const FR_ROW: ProgrammeRow = {
  source: 'parcoursup',
  sourceKey: 'FR-1234',
  sourceUrl: 'https://www.parcoursup.fr/index.php?desc=formation&cod_aff_form=1234',
  title: 'Licence Informatique',
  university: { name: 'Université de Nantes', website: 'https://www.univ-nantes.fr' },
  countryCode: 'FR',
  city: 'Nantes',
  fields: ['Informatique'],
  languages: ['fr'],
  fetchedAt: '2026-11-30T10:00:00.000Z',
};

export const AU_ROW: ProgrammeRow = {
  source: 'cricos',
  sourceKey: 'CRICOS098765',
  sourceUrl: 'https://cricos.education.gov.au/Course/CourseDetails.aspx?CourseId=098765',
  title: 'Bachelor of Information Technology',
  university: { name: 'University of Melbourne', website: 'https://www.unimelb.edu.au' },
  countryCode: 'AU',
  city: 'Melbourne',
  fields: ['Information Technology'],
  tuition: { amount: 50_000, currency: 'AUD', period: 'year', asShown: 'A$50,000 per year' },
  durationMonths: 36,
  languages: ['en'],
  fetchedAt: '2026-11-30T10:00:00.000Z',
};

const missing = { value: null, sourceUrl: null, quote: null } as const;

export const DE_RAW: RawDetailExtraction = {
  overview: { value: 'Bachelor of Science in Computer Science', sourceUrl: DE_PROGRAMME_URL, quote: DE_OVERVIEW_QUOTE },
  durationMonths: { value: 36, sourceUrl: DE_PROGRAMME_URL, quote: DE_DURATION_QUOTE },
  languages: { value: ['English'], sourceUrl: DE_PROGRAMME_URL, quote: DE_LANGUAGE_QUOTE },
  startDates: { value: ['October 2027'], sourceUrl: DE_PROGRAMME_URL, quote: DE_START_QUOTE },
  fees: [
    {
      status: 'international',
      amount: 1500,
      currency: 'EUR',
      period: 'semester',
      sourceUrl: DE_FEES_URL,
      quote: DE_FEE_QUOTE,
    },
  ],
  deadlines: [
    {
      intake: '2027-autumn',
      label: 'Winter semester application',
      date: '2027-07-15',
      sourceUrl: DE_PROGRAMME_URL,
      quote: DE_DEADLINE_QUOTE,
    },
  ],
  route: {
    name: 'uni-assist',
    url: 'https://www.uni-assist.de/apply/',
    sourceUrl: DE_PROGRAMME_URL,
    quote: DE_ROUTE_QUOTE,
  },
  requirements: [
    {
      diploma: 'International Baccalaureate',
      text: 'At least 36 points, including Mathematics at Higher Level',
      sourceUrl: DE_PROGRAMME_URL,
      quote: DE_IB_QUOTE,
    },
  ],
  languageTests: [
    {
      kind: 'IELTS',
      lang: 'en',
      min: 6.5,
      sourceUrl: DE_PROGRAMME_URL,
      quote: DE_IELTS_QUOTE,
    },
  ],
  scholarships: missing,
  applyUrl: { value: 'https://www.tum.de/en/studies/application', sourceUrl: DE_PROGRAMME_URL, quote: DE_APPLY_QUOTE },
};

export const FR_RAW: RawDetailExtraction = {
  overview: { value: 'Licence Informatique', sourceUrl: FR_PROGRAMME_URL, quote: FR_OVERVIEW_QUOTE },
  durationMonths: missing,
  languages: missing,
  startDates: missing,
  fees: [
    {
      status: 'statutory',
      amount: 178,
      currency: 'EUR',
      period: 'year',
      sourceUrl: FR_PROGRAMME_URL,
      quote: FR_FEE_QUOTE,
    },
  ],
  deadlines: [
    {
      intake: '2027-autumn',
      label: 'Parcoursup application',
      date: '2027-01-20',
      sourceUrl: FR_PROGRAMME_URL,
      quote: FR_DEADLINE_QUOTE,
    },
  ],
  route: { name: 'Parcoursup', url: 'https://www.parcoursup.fr/', sourceUrl: FR_PROGRAMME_URL, quote: FR_ROUTE_QUOTE },
  requirements: [
    {
      diploma: 'Baccalauréat',
      text: 'Baccalauréat général with a strong mathematical background',
      sourceUrl: FR_PROGRAMME_URL,
      quote: FR_REQUIREMENT_QUOTE,
    },
  ],
  languageTests: [],
  scholarships: {
    value: 'Bourses sur critères sociaux',
    sourceUrl: FR_PROGRAMME_URL,
    quote: FR_SCHOLARSHIP_QUOTE,
  },
  applyUrl: missing,
};

export const AU_RAW: RawDetailExtraction = {
  overview: {
    value: 'Bachelor of Information Technology',
    sourceUrl: AU_PROGRAMME_URL,
    quote: AU_OVERVIEW_QUOTE,
  },
  durationMonths: missing,
  languages: missing,
  startDates: missing,
  fees: [
    {
      status: 'international',
      amount: 52_000,
      currency: 'AUD',
      period: 'year',
      sourceUrl: AU_PROGRAMME_URL,
      quote: AU_FEE_QUOTE,
    },
  ],
  deadlines: [
    {
      intake: '2027-1',
      label: 'Semester 1 international application',
      date: '2026-10-31',
      sourceUrl: AU_PROGRAMME_URL,
      quote: AU_DEADLINE_QUOTE,
    },
  ],
  route: { name: null, url: null, sourceUrl: null, quote: null },
  requirements: [
    {
      diploma: 'International Baccalaureate',
      text: 'Minimum of 31 points',
      sourceUrl: AU_PROGRAMME_URL,
      quote: AU_IB_QUOTE,
    },
  ],
  languageTests: [
    { kind: 'IELTS', lang: 'en', min: 6.5, sourceUrl: AU_PROGRAMME_URL, quote: AU_IELTS_QUOTE },
  ],
  scholarships: {
    value: 'Melbourne International Undergraduate Scholarship',
    sourceUrl: AU_PROGRAMME_URL,
    quote: AU_SCHOLARSHIP_QUOTE,
  },
  applyUrl: missing,
};

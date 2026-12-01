/**
 * Detail-eligibility eval fixtures: programmes with verified facts and the student profiles the
 * case matrix pairs them with. Every fact here mirrors a real published requirement pattern; the
 * eval only re-checks the offline verdict code, so no page text or network is involved.
 */
import type {
  CheckedFact,
  Diploma,
  LanguageTest,
  Profile,
  ProgrammeDetail,
} from '../../../src/core/contracts';

export const CHECKED_AT = '2026-11-30';

function verified<T>(url: string, quote: string, value: T): CheckedFact<T> {
  return {
    status: 'verified',
    value,
    source: { url, quote, kind: 'official', checkedAt: CHECKED_AT },
    officialUrl: url,
  };
}

function missing<T>(): CheckedFact<T> {
  return { status: 'not_published', value: null, source: null, officialUrl: null };
}

function base(name: string, url: string): ProgrammeDetail {
  return {
    key: url,
    title: `${name} BSc`,
    university: { name },
    countryCode: '',
    officialUrl: url,
    overview: verified(url, `${name} teaches computer science.`, 'Computer Science'),
    durationMonths: verified(url, 'The programme lasts 36 months.', 36),
    languages: verified(url, 'The programme is taught in English.', ['en']),
    startDates: verified(url, 'Programmes start in September 2027.', ['September 2027']),
    fees: [],
    deadlines: [],
    route: missing(),
    requirements: [],
    languageTests: [],
    scholarships: missing(),
    applyUrl: missing(),
    checkedAt: CHECKED_AT,
  };
}

function requirement(
  diploma: string,
  text: string,
  url: string,
): { diploma: string; text: CheckedFact<string> } {
  return { diploma, text: verified(url, text, text) };
}

function language(
  kind: LanguageTest['kind'],
  min: number,
  url: string,
): { kind: string; lang: string; min: CheckedFact<number> } {
  return { kind, lang: 'en', min: verified(url, `IELTS ${min} is required.`, min) };
}

function deadline(programme: ProgrammeDetail, intake: string, date: string): ProgrammeDetail {
  programme.deadlines.push({
    intake,
    label: `${intake} entry`,
    date: verified(programme.officialUrl!, `The ${intake} deadline is ${date}.`, date),
  });
  return programme;
}

function programme(
  name: string,
  countryCode: string,
  url: string,
  requirements: ProgrammeDetail['requirements'],
  languages: ProgrammeDetail['languageTests'],
  intake: string,
  deadlineDate: string,
): ProgrammeDetail {
  const detail = base(name, url);
  detail.countryCode = countryCode;
  detail.requirements = requirements;
  detail.languageTests = languages;
  return deadline(detail, intake, deadlineDate);
}

export const PROGRAMMES = {
  de: programme(
    'Technical University of Munich',
    'DE',
    'https://www.tum.de/en/studies/degree-programs/detail/computer-science-bachelor',
    [requirement('IB', 'Applicants need at least 36 points, including Mathematics at Higher Level.', 'https://www.tum.de/en/studies/degree-programs/detail/computer-science-bachelor')],
    [language('IELTS', 6.5, 'https://www.tum.de/en/studies/degree-programs/detail/computer-science-bachelor')],
    '2027-winter',
    '2027-07-15',
  ),
  gb: programme(
    'University of Manchester',
    'GB',
    'https://www.manchester.ac.uk/study/undergraduate/courses/2027/computer-science',
    [requirement('A-Level', 'AAA including Mathematics.', 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/computer-science')],
    [language('IELTS', 6.0, 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/computer-science')],
    '2027-autumn',
    '2027-01-14',
  ),
  ie: programme(
    'University College Dublin',
    'IE',
    'https://www.ucd.ie/courses/computer-science-bsc',
    [requirement('IB', 'A minimum of 30 points.', 'https://www.ucd.ie/courses/computer-science-bsc')],
    [language('IELTS', 6.5, 'https://www.ucd.ie/courses/computer-science-bsc')],
    '2027-autumn',
    '2027-02-01',
  ),
  nl: programme(
    'Delft University of Technology',
    'NL',
    'https://www.tudelft.nl/en/education/programmes/bachelors/computer-science',
    [requirement('IB', 'At least 36 points.', 'https://www.tudelft.nl/en/education/programmes/bachelors/computer-science')],
    [language('IELTS', 6.5, 'https://www.tudelft.nl/en/education/programmes/bachelors/computer-science')],
    '2027-autumn',
    '2027-01-15',
  ),
  fr: programme(
    'Université Paris-Saclay',
    'FR',
    'https://www.universite-paris-saclay.fr/en/education/licence/computer-science',
    [requirement('Baccalauréat', 'The Baccalauréat général is the usual entry qualification.', 'https://www.universite-paris-saclay.fr/en/education/licence/computer-science')],
    [],
    '2027-autumn',
    '2027-03-15',
  ),
  es: programme(
    'Universidad Politécnica de Madrid',
    'ES',
    'https://www.upm.es/internacional/students/degrees/computer-science',
    [requirement('IB', 'At least 32 points.', 'https://www.upm.es/internacional/students/degrees/computer-science')],
    [],
    '2027-autumn',
    '2027-06-30',
  ),
  it: programme(
    'Politecnico di Milano',
    'IT',
    'https://www.polimi.it/en/programmes/laurea/computer-science',
    [requirement('IB', 'At least 30 points.', 'https://www.polimi.it/en/programmes/laurea/computer-science')],
    [],
    '2027-autumn',
    '2027-05-15',
  ),
  ca: programme(
    'University of British Columbia',
    'CA',
    'https://www.ubc.ca/undergraduate/computer-science',
    [requirement('IB', 'At least 34 points.', 'https://www.ubc.ca/undergraduate/computer-science')],
    [language('IELTS', 6.5, 'https://www.ubc.ca/undergraduate/computer-science')],
    '2027-winter',
    '2027-01-15',
  ),
  us: programme(
    'Massachusetts Institute of Technology',
    'US',
    'https://mitadmissions.org/apply/firstyear/',
    [requirement('High School', 'A high school diploma with strong grades in mathematics.', 'https://mitadmissions.org/apply/firstyear/')],
    [language('TOEFL', 90, 'https://mitadmissions.org/apply/firstyear/')],
    '2027-fall',
    '2027-01-01',
  ),
  au: programme(
    'University of Melbourne',
    'AU',
    'https://study.unimelb.edu.au/find/courses/undergraduate/bachelor-of-science',
    [requirement('IB', 'A minimum of 31 points.', 'https://study.unimelb.edu.au/find/courses/undergraduate/bachelor-of-science')],
    [language('IELTS', 6.5, 'https://study.unimelb.edu.au/find/courses/undergraduate/bachelor-of-science')],
    '2027-semester-1',
    '2027-05-31',
  ),
  se: programme(
    'KTH Royal Institute of Technology',
    'SE',
    'https://www.kth.se/en/studies/bachelor/computer-science',
    [requirement('IB', 'At least 34 points.', 'https://www.kth.se/en/studies/bachelor/computer-science')],
    [language('IELTS', 6.5, 'https://www.kth.se/en/studies/bachelor/computer-science')],
    '2027-autumn',
    '2027-01-15',
  ),
  fi: programme(
    'Aalto University',
    'FI',
    'https://www.aalto.fi/en/study-at-aalto/bachelor-in-computer-science',
    [requirement('IB', 'At least 30 points.', 'https://www.aalto.fi/en/study-at-aalto/bachelor-in-computer-science')],
    [language('IELTS', 6.5, 'https://www.aalto.fi/en/study-at-aalto/bachelor-in-computer-science')],
    '2027-autumn',
    '2027-01-15',
  ),
  at: programme(
    'TU Wien',
    'AT',
    'https://www.tuwien.at/en/studies/computer-science',
    [requirement('IB', 'At least 30 points.', 'https://www.tuwien.at/en/studies/computer-science')],
    [language('IELTS', 6.0, 'https://www.tuwien.at/en/studies/computer-science')],
    '2027-winter',
    '2027-06-01',
  ),
  ch: programme(
    'ETH Zurich',
    'CH',
    'https://ethz.ch/en/studies/bachelor/computer-science',
    [requirement('IB', 'At least 38 points.', 'https://ethz.ch/en/studies/bachelor/computer-science')],
    [language('IELTS', 7.0, 'https://ethz.ch/en/studies/bachelor/computer-science')],
    '2027-autumn',
    '2027-04-30',
  ),
  dk: programme(
    'Technical University of Denmark',
    'DK',
    'https://www.dtu.dk/english/education/bachelor/computer-science',
    [requirement('IB', 'At least 34 points.', 'https://www.dtu.dk/english/education/bachelor/computer-science')],
    [language('IELTS', 6.5, 'https://www.dtu.dk/english/education/bachelor/computer-science')],
    '2027-autumn',
    '2027-01-15',
  ),
  pl: programme(
    'University of Warsaw',
    'PL',
    'https://www.uw.edu.pl/en/education/computer-science',
    [requirement('IB', 'At least 32 points.', 'https://www.uw.edu.pl/en/education/computer-science')],
    [language('IELTS', 6.0, 'https://www.uw.edu.pl/en/education/computer-science')],
    '2027-autumn',
    '2027-07-01',
  ),
  jp: programme(
    'University of Tokyo',
    'JP',
    'https://www.u-tokyo.ac.jp/en/prospective-students/undergraduate.html',
    [requirement('IB', 'At least 38 points.', 'https://www.u-tokyo.ac.jp/en/prospective-students/undergraduate.html')],
    [language('IELTS', 7.0, 'https://www.u-tokyo.ac.jp/en/prospective-students/undergraduate.html')],
    '2027-autumn',
    '2027-01-10',
  ),
  kr: programme(
    'Seoul National University',
    'KR',
    'https://en.snu.ac.kr/admission/undergraduate',
    [requirement('IB', 'At least 36 points.', 'https://en.snu.ac.kr/admission/undergraduate')],
    [language('IELTS', 6.5, 'https://en.snu.ac.kr/admission/undergraduate')],
    '2027-spring',
    '2027-01-05',
  ),
} satisfies Record<string, ProgrammeDetail>;

const IB_DIPLOMA: Diploma = { kind: 'IB', country: 'CO', name: 'International Baccalaureate' };
const A_LEVELS: Diploma = { kind: 'A_LEVELS', country: 'GB' };
const US_HSD: Diploma = { kind: 'US_HSD', country: 'US' };
const US_AP: Diploma = { kind: 'AP', country: 'US' };
const CO_BACHILLER: Diploma = { kind: 'NATIONAL', country: 'CO', name: 'Bachiller Académico' };
const MX_BACHILLERATO: Diploma = { kind: 'NATIONAL', country: 'MX', name: 'Bachillerato General' };
const VN_THPT: Diploma = { kind: 'NATIONAL', country: 'VN', name: 'Bằng tốt nghiệp THPT' };
const DE_ABITUR: Diploma = { kind: 'NATIONAL', country: 'DE', name: 'Abitur' };
const IE_LEAVING: Diploma = { kind: 'NATIONAL', country: 'IE', name: 'Leaving Certificate' };

function student(overrides: Partial<Profile>): Profile {
  return {
    name: 'Ana',
    primaryLang: 'es',
    uiLang: 'en',
    languages: [],
    program: 'IB',
    intakeYear: 2027,
    ...overrides,
  };
}

const IB_SUBJECTS = [
  { name: 'Mathematics', level: 'HL' as const, score: 6 },
  { name: 'Physics', level: 'SL' as const, score: 5 },
];

export const PROFILES = {
  ibKnown: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'IB',
    diploma: IB_DIPLOMA,
    grades: { ib: { predictedTotal: 38, subjects: IB_SUBJECTS } },
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  }),
  ibBelow: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'IB',
    diploma: IB_DIPLOMA,
    grades: { ib: { predictedTotal: 33, subjects: IB_SUBJECTS } },
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  }),
  ibSubjectsMissing: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'IB',
    diploma: IB_DIPLOMA,
    grades: { ib: { predictedTotal: 37, subjects: [] } },
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  }),
  ibGradesMissing: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'IB',
    diploma: IB_DIPLOMA,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  }),
  ibNoLanguageTest: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'IB',
    diploma: IB_DIPLOMA,
    grades: { ib: { predictedTotal: 38, subjects: IB_SUBJECTS } },
  }),
  aLevels: student({
    nationalities: ['GB'],
    residence: 'GB',
    residenceYears: 4,
    program: 'US',
    diploma: A_LEVELS,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7 }],
  }),
  aLevelsTwoYears: student({
    nationalities: ['GB'],
    residence: 'GB',
    residenceYears: 2,
    program: 'US',
    diploma: A_LEVELS,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7 }],
  }),
  usAp: student({
    nationalities: ['US'],
    residence: 'US',
    program: 'AP',
    diploma: US_AP,
    grades: { ap: { gpa: 3.8, exams: [{ name: 'Calculus BC', score: 5 }] } },
    languageTests: [{ kind: 'TOEFL', lang: 'en', score: 100 }],
  }),
  usHsd: student({
    nationalities: ['US'],
    residence: 'US',
    program: 'US',
    diploma: US_HSD,
    grades: { us: { gpaUnweighted: 3.4 } },
    languageTests: [{ kind: 'TOEFL', lang: 'en', score: 90 }],
  }),
  coNational: student({
    nationalities: ['CO'],
    residence: 'CO',
    program: 'US',
    diploma: CO_BACHILLER,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 6.5 }],
  }),
  mxNational: student({
    nationalities: ['MX'],
    residence: 'MX',
    program: 'US',
    diploma: MX_BACHILLERATO,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 6.5 }],
  }),
  vnNational: student({
    nationalities: ['VN'],
    residence: 'VN',
    program: 'US',
    diploma: VN_THPT,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 6.5 }],
  }),
  euGerman: student({
    nationalities: ['DE'],
    residence: 'DE',
    program: 'US',
    diploma: DE_ABITUR,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7 }],
  }),
  irishTwelveYears: student({
    nationalities: ['IE'],
    residence: 'IE',
    residenceYears: 12,
    program: 'US',
    diploma: IE_LEAVING,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7 }],
  }),
  irishTwoYears: student({
    nationalities: ['IE'],
    residence: 'IE',
    residenceYears: 2,
    program: 'US',
    diploma: IE_LEAVING,
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7 }],
  }),
  unknown: student({ program: 'IB' }),
  noNationality: student({
    program: 'IB',
    diploma: IB_DIPLOMA,
    grades: { ib: { predictedTotal: 38, subjects: IB_SUBJECTS } },
    languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  }),
} satisfies Record<string, Profile>;

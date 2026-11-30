/**
 * Australia country rules (plan 44, W2.D). Australian and New Zealand citizens
 * are domestic (Commonwealth supported places or domestic full-fee places);
 * everyone else needs a subclass 500 visa and pays the provider’s CRICOS course
 * fee. The visa mechanics are federal and deterministic: funds, OSHC and the
 * English floor with its passport exemptions.
 *
 * Sources read on 2026-11-30: Home Affairs for the subclass 500 cost, the
 * AUD 29,710 living-cost figure and the current English test table; Study Assist
 * for Commonwealth supported place eligibility; UAC for the route, the IB
 * conversion and the 2027 key dates; Study Australia for the fee structure.
 */
import type {
  CountryRulesResult,
  FeeStatus,
  Money,
  Profile,
  RecognitionClass,
  RouteDeadline,
  RuleCitation,
  RuleVerdict,
} from '../contracts';

export interface AustraliaContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

const EFFECTIVE_YEAR = 2026;

interface Source {
  url: string;
  effectiveYear: number;
  note?: string;
}

type SourceKey =
  | 'fees'
  | 'domesticFees'
  | 'recognition'
  | 'uac'
  | 'uacIb'
  | 'visa'
  | 'visaNz'
  | 'english';

const SOURCES: Record<SourceKey, Source> = {
  // Study Australia: tuition varies by provider, level and location; the course
  // search publishes the CRICOS course fee.
  fees: {
    url: 'https://www.studyaustralia.gov.au/en/life-in-australia/living-and-education-costs',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study Assist: CSP eligibility includes Australian citizens, NZ citizens
  // studying in Australia, and Australian permanent visa holders.
  domesticFees: {
    url: 'https://www.studyassist.gov.au/financial-and-study-support/commonwealth-supported-places-csps',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // UAC: Australian Year 12, IB and NCEA Level 3 can apply through UAC; other
  // international qualifications usually apply directly to the university.
  recognition: {
    url: 'https://uac.edu.au/future-applicants/who-can-apply-to-uni-through-uac',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // UAC key dates: 2027 international application deadlines (10 December 2026,
  // 15 January 2027) and the monthly international offer rounds.
  uac: { url: 'https://uac.edu.au/key-dates', effectiveYear: EFFECTIVE_YEAR },
  // UAC: institutions accept the IB Diploma as equivalent to an Australian Year 12
  // qualification and convert the IBAS to a Combined Rank comparable with the ATAR.
  uacIb: {
    url: 'https://uac.edu.au/future-applicants/admission-criteria/ib-applicants',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Home Affairs: subclass 500 costs from AUD 2,500; 12-month living costs are
  // AUD 29,710 for a student; OSHC is required.
  visa: {
    url: 'https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-listing/student-500',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Home Affairs: NZ citizens do not need a visa before travelling; they get an
  // SCV (subclass 444) on arrival.
  visaNz: {
    url: 'https://immi.homeaffairs.gov.au/entering-and-leaving-australia/new-zealand-citizens/overview',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Home Affairs: for tests taken on or after 7 August 2025 the student-visa
  // minimum is IELTS Academic 6.0 / PTE 47 / TOEFL iBT 67; passport holders from
  // the UK, USA, Canada, NZ and Ireland are exempt from English evidence.
  english: {
    url: 'https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-listing/student-500',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'English language evidence section, tests taken on or after 7 August 2025',
  },
};

/** Subclass 500 visa application charge, in AUD (from Home Affairs). */
const VISA_FEE = 2500;
/** 12-month living costs for a single student, in AUD (Home Affairs). */
const LIVING_COSTS = 29710;

/** Home Affairs: passport holders exempt from English evidence for subclass 500. */
const ENGLISH_EXEMPT: Record<string, true> = {
  GB: true,
  US: true,
  CA: true,
  NZ: true,
  IE: true,
};

const DOMESTIC: Record<string, true> = { AU: true, NZ: true };

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'AUD', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? (profile.citizenship ? [profile.citizenship] : []);
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: AustraliaContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Next Semester 1 intake. UAC’s international rounds run into January. */
function resolveIntakeYear(profile: Profile, ctx: AustraliaContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 0, 15) ? year + 1 : year;
}

// ---------- fees ----------

interface FeeAnswer {
  feeStatus: RuleVerdict<FeeStatus>;
  defaultFee: RuleVerdict<Money | null>;
}

function feeVerdicts(profile: Profile): FeeAnswer {
  const nats = nationalities(profile);

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality decides the fee class: Australian citizens, New Zealand citizens and Australian permanent visa holders are domestic; everyone else is an international student who pays full tuition.',
        citation: citation('domesticFees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality is known; the amount is set by the provider and course.',
        citation: citation('domesticFees'),
        needs: ['nationalities'],
      },
    };
  }

  if (nats.some((code) => DOMESTIC[code] === true)) {
    return {
      feeStatus: {
        value: 'home',
        reason:
          'Australian citizens, New Zealand citizens studying in Australia and Australian permanent visa holders are domestic students. Most domestic undergraduates get a Commonwealth supported place, where the government subsidises the course and the student pays a contribution; some places are domestic full-fee.',
        citation: citation('domesticFees'),
      },
      defaultFee: {
        value: null,
        reason:
          'The student contribution depends on the discipline band, the provider and whether a Commonwealth supported place is offered; there is no single national figure. Check the provider’s course page.',
        citation: citation('domesticFees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason:
        'International students pay full tuition; the Commonwealth supported place system does not apply. Australian permanent visa holders are domestic even with another nationality, but the profile records nationality only. Each provider publishes the international course fee on its CRICOS registration and course page.',
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'International tuition is set per provider and course (and can change by year), so there is no national figure. Use the CRICOS course fee or the provider’s international fee page.',
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return {
      value: 'unknown',
      reason:
        'Add your school-leaving diploma (kind, country, name) to check Australian entry. Australian Year 12, the IB and NZ NCEA Level 3 have defined admission routes; other overseas qualifications are assessed by the university.',
      citation: citation('recognition'),
      needs: ['diploma'],
    };
  }

  const kind = diploma.kind;
  const country = (diploma.country ?? '').trim().toUpperCase();

  if (kind === 'NATIONAL' && country === 'AU') {
    return {
      value: 'direct',
      reason:
        'An Australian Year 12 qualification is the domestic entry credential, and UAC converts your ATAR or equivalent into a selection rank. Each course sets prerequisites and a cut-off, so check the course page.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'UAC’s participating institutions accept the IB Diploma and Bilingual Diploma as equivalent to an Australian Year 12 qualification. UAC converts the IB Admissions Score to a Combined Rank comparable with the ATAR; selection is still competitive and some courses add prerequisites.',
      citation: citation('uacIb'),
    };
  }

  if (kind === 'NATIONAL' && country === 'NZ') {
    return {
      value: 'direct',
      reason:
        'NZ NCEA Level 3 is a recognised school-leaving qualification for UAC applicants, with an ATAR-equivalent rank. Each university sets course prerequisites, so check the course page.',
      citation: citation('recognition'),
    };
  }

  return {
    value: 'unknown',
    reason: `Australian universities assess a foreign secondary qualification (${diploma.country || 'country unknown'}) themselves and convert it to an ATAR-equivalent rank; there is no national recognition database. UAC only accepts Australian Year 12, the IB and NZ NCEA Level 3 — other international qualifications usually apply directly to the university.`,
    citation: citation('recognition'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: AustraliaContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-semester-1`,
      label: 'UAC: international application deadline for the December offer round (typical; monthly rounds follow)',
      date: `${year - 1}-12-10`,
    },
    {
      intake: `${year}-semester-1`,
      label: 'UAC: international application deadline for the January offer round (typical; monthly rounds follow)',
      date: `${year}-01-15`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    { name: 'UAC (NSW and ACT)', url: SOURCES.uac.url, deadlines },
    { name: 'VTAC (Victoria)', url: 'https://www.vtac.edu.au/', deadlines: [] },
    { name: 'QTAC (Queensland)', url: 'https://www.qtac.edu.au/', deadlines: [] },
    { name: 'SATAC (South Australia and Northern Territory)', url: 'https://www.satac.edu.au/', deadlines: [] },
    { name: 'TISC (Western Australia)', url: 'https://www.tisc.edu.au/', deadlines: [] },
    {
      name: 'Direct to the university',
      url: SOURCES.recognition.url,
      deadlines: [],
    },
  ];
}

// ---------- visa and language ----------

function visaVerdict(profile: Profile): RuleVerdict<{ required: boolean | null; fundsProof?: Money }> {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      value: { required: null },
      reason:
        'Nationality is needed: Australian citizens need no visa, New Zealand citizens get a Special Category visa on arrival, and everyone else needs a subclass 500 Student visa.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.includes('AU')) {
    return {
      value: { required: false },
      reason: 'Australian citizens do not need a student visa to study in Australia.',
      citation: citation('visa'),
    };
  }

  if (nats.includes('NZ')) {
    return {
      value: { required: false },
      reason:
        'New Zealand citizens with a valid NZ passport do not need to apply for a visa before travelling; they are granted a Special Category visa (subclass 444) on arrival, which lets them study.',
      citation: citation('visaNz'),
    };
  }

  return {
    value: { required: true, fundsProof: money(LIVING_COSTS, 'year') },
    reason: `A subclass 500 Student visa needs a Confirmation of Enrolment, Overseas Student Health Cover (OSHC), and evidence of funds for 12 months of living costs (AUD ${LIVING_COSTS.toLocaleString('en-AU')} for a single student), tuition and travel. The visa application charge starts at AUD ${VISA_FEE.toLocaleString('en-AU')} for the main applicant; from 28 November 2026 an extra Onshore Application Charge of AUD 1,500 per applicant applies when you lodge in Australia under an exemption to the offshore rule.`,
    citation: citation('visa'),
  };
}

function languageFloorVerdict(profile: Profile): RuleVerdict<string | null> {
  const nats = nationalities(profile);

  if (nats.some((code) => ENGLISH_EXEMPT[code] === true)) {
    return {
      value: null,
      reason:
        'You are exempt from giving English test evidence for the subclass 500 visa because you are a citizen and passport holder of the UK, USA, Canada, New Zealand or Ireland. The university can still set its own English admission requirement.',
      citation: citation('english', 'English language evidence exemptions'),
    };
  }

  return {
    value: 'IELTS Academic 6.0',
    reason:
      'When the document checklist requires English evidence, the minimum for tests taken on or after 7 August 2025 is IELTS Academic 6.0 overall (PTE Academic 47, TOEFL iBT 67); packaged ELICOS lowers the floor to 5.5 with 10 weeks and 5.0 with 20 weeks. Five years of study in English in Australia, the UK, USA, Canada, NZ, South Africa or Ireland also exempts you. The university’s admission requirement is often higher — check the course.',
    citation: citation('english', 'English language evidence section, tests on or after 2025-08-07'),
    ...(nats.length ? {} : { needs: ['nationalities' as const] }),
  };
}

// ---------- entry point ----------

/** Deterministic Australian country rules. Always answers for AU. */
export function evaluateAustralia(
  profile: Profile,
  ctx: AustraliaContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'AU',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(profile),
  };
}

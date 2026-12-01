/**
 * Denmark country rules (plan 41, W7). Pure functions over the free tuition for
 * EU/EEA/Swiss students, the Optagelse.dk deadline and the SIRI residence
 * permit. Every value was read on the official page named in SOURCES on
 * 2026-12-01.
 */
import type {
  CountryRulesResult,
  FeeStatus,
  Money,
  Profile,
  ProfileField,
  RecognitionClass,
  RouteDeadline,
  RuleCitation,
  RuleVerdict,
} from '../contracts';

export interface DenmarkContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

const EFFECTIVE_YEAR = 2026;

interface Source {
  url: string;
  effectiveYear: number;
  note?: string;
}

type SourceKey = 'fees' | 'permit' | 'admission' | 'language';

const SOURCES: Record<SourceKey, Source> = {
  // Study in Denmark (Ministry of Higher Education and Science):
  // "Higher education in Denmark is free for students from the EU/EEA and
  // Switzerland"; "Annual tuition fees for full-degree students … DKK
  // 45,000-120,000".
  fees: {
    url: 'https://studyindenmark.dk/study-options/tuition-fees-and-scholarships',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // SIRI via nyidanmark.dk: "you have sufficient funds, if your disposable
  // amount corresponds to DKK 7,426 (2026 level) per month"; maximum DKK
  // 89,112; "Processing fee DKK 3,060".
  permit: {
    url: 'https://www.nyidanmark.dk/en-GB/You-want-to-apply/Study/Higher-Education',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Uddannelses- og Forskningsstyrelsen: "The deadline for applications to most
  // higher education programmes is 15 March, 12:00 noon"; Optagelse.dk; the
  // institution decides admission on the foreign qualification.
  admission: {
    url: 'https://ufsn.dk/english/education/recognition-and-transparency/recognition-guide/admission-he',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Denmark: English "comparable to 'English B' in the Danish upper
  // secondary school"; Danish-taught programmes need Studieprøven i dansk som
  // andetsprog or Danskprøve 2.
  language: {
    url: 'https://studyindenmark.dk/study-options/how-to-apply/language-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Annual fee range for non-EU/EEA students quoted by Study in Denmark, in DKK. */
const FEE_MIN = 45000;
const FEE_MAX = 120000;
/** SIRI self-support amount per month and the 12-month maximum, 2026 level. */
const SUPPORT_MONTH = 7426;
const SUPPORT_YEAR = 89112;
/** SIRI processing fee for the student residence permit. */
const PERMIT_FEE = 3060;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

const dkk = (amount: number): string => amount.toLocaleString('en-GB');

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'DKK', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? [];
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: DenmarkContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** 15 March is the deadline of the autumn intake; after it the next cycle is meant. */
function resolveIntakeYear(profile: Profile, ctx: DenmarkContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 2, 15) ? year + 1 : year;
}

// ---------- fees ----------

function feeVerdicts(profile: Profile): {
  feeStatus: RuleVerdict<FeeStatus>;
  defaultFee: RuleVerdict<Money | null>;
} {
  const nats = nationalities(profile);

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed: higher education is free for EU/EEA and Swiss students and for students with a Danish permanent residence permit, while other students pay tuition.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality is known.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      feeStatus: {
        value: 'eu',
        reason:
          'Higher education in Denmark is free for students from the EU/EEA and Switzerland and for students who are entitled to the same status as Danish citizens under EU law; the same applies to students with permanent residence or a residence permit granted for a purpose other than study.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'year'),
        reason: 'No tuition for EU/EEA and Swiss students.',
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `All other students must pay tuition: full-degree students are quoted DKK ${dkk(FEE_MIN)}-${dkk(FEE_MAX)} per year, and each institution sets the exact amount.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason: `Each institution sets its own tuition; Study in Denmark quotes DKK ${dkk(FEE_MIN)}-${dkk(FEE_MAX)} per year for full-degree students.`,
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function unknownRecognition(reason: string, needs: ProfileField[]): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('admission'), needs };
}

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Danish admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'The institution decides admission on your foreign qualification; the Danish Agency for Higher Education and Science publishes general level assessments per country and can assess the level of your certificate on request. Check the programme’s entry requirements and any local grade or exam requirement.',
    citation: citation('admission'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: DenmarkContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const date = `${year}-03-15`;
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'Optagelse.dk: most higher education programmes, 12:00 noon',
      date,
    },
  ].filter(() => profile.intakeYear !== undefined || date >= today);

  return [
    {
      name: 'Optagelse.dk',
      url: citation('admission').url,
      deadlines,
    },
  ];
}

// ---------- visa and language ----------

function visaVerdict(
  profile: Profile,
): RuleVerdict<{ required: boolean | null; fundsProof?: Money }> {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      value: { required: null },
      reason:
        'Nationality is needed: EU/EEA and Swiss students need no residence permit; everyone else needs one for a stay over three months.',
      citation: citation('permit'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss citizens do not need a residence permit for study; register with the Danish International Citizen Service or the local municipality for stays over three months.',
      citation: citation('permit'),
    };
  }

  return {
    value: { required: true, fundsProof: money(SUPPORT_MONTH, 'month') },
    reason: `Non-EU/EEA students need a residence permit before entry; SIRI requires self-support of DKK ${dkk(SUPPORT_MONTH)} per month (2026 level), documented for 12 months at most (DKK ${dkk(SUPPORT_YEAR)}), and charges a processing fee of DKK ${dkk(PERMIT_FEE)}.`,
    citation: citation('permit', 'SIRI: self-support 2026 level'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'English comparable to “English B” in the Danish gymnasium for English-taught programmes (some require “English A”); Danish-taught programmes need Studieprøven i dansk som andetsprog or Danskprøve 2 (Danskprøve 3 for some).',
    reason:
      'Denmark sets this national minimum; the institution fixes the accepted test and the score, so the IELTS/TOEFL cut-off differs per programme.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

/** Deterministic Danish country rules. Always answers for DK. */
export function evaluateDenmark(profile: Profile, ctx: DenmarkContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'DK',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

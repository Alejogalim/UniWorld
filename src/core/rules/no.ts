/**
 * Norway country rules (plan 41, W7). Pure functions over the tuition fees
 * introduced for non-EU/EEA students in 2023, the Samordna Opptak deadline and
 * the UDI study permit. Every value was read on the official page named in
 * SOURCES on 2026-12-01.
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

export interface NorwayContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

const EFFECTIVE_YEAR = 2026;

interface Source {
  url: string;
  effectiveYear: number;
  note?: string;
}

type SourceKey = 'fees' | 'costs' | 'deadlines';

const SOURCES: Record<SourceKey, Source> = {
  // Study in Norway (HK-dir): "Degree seeking students from outside of EU/EEA
  // and Switzerland must normally pay tuition fees at Norwegian institutions";
  // "Students from the EU/EEA area are normally exempted".
  fees: {
    url: 'https://studyinnorway.no/tuition-fees-students',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Norway: living costs "NOK 15 488 per month or NOK 170 368 per year
  // (2026-2027)"; semester fee "approximately 1000 NOK per semester"; the GSU
  // list; "For courses where the language of instruction is Norwegian,
  // proficiency in a Nordic language is required".
  costs: {
    url: 'https://studyinnorway.no/cost-and-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Samordna Opptak: "15. April The application deadline for most applicants";
  // results "20. July".
  deadlines: {
    url: 'https://www.samordnaopptak.no/info/english/',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Living-cost amount UDI and the institutions require, per month and per year (2026/27). */
const LIVING_MONTH = 15488;
const LIVING_YEAR = 170368;
/** Semester fee to the student welfare organisation, rounded as published. */
const SEMESTER_FEE = 1000;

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

const nok = (amount: number): string => amount.toLocaleString('en-GB');

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'NOK', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? [];
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: NorwayContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** 15 April is the deadline of the autumn intake; after it the next cycle is meant. */
function resolveIntakeYear(profile: Profile, ctx: NorwayContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 3, 15) ? year + 1 : year;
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
          'Nationality is needed: students from outside the EU/EEA and Switzerland normally pay tuition, while EU/EEA students are exempt at public institutions.',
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
        reason: `EU/EEA and Swiss students are exempt from tuition at public institutions; everyone pays the semester fee of about NOK ${nok(SEMESTER_FEE)} to the student welfare organisation.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'year'),
        reason: `No tuition for EU/EEA/Swiss students at public institutions; the semester fee is about NOK ${nok(SEMESTER_FEE)}.`,
        citation: citation('costs'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason:
        'Students from outside the EU/EEA and Switzerland normally pay tuition; each institution sets the fee per programme. Exemptions exist for students covered by an exchange agreement, NORPART/NORHED, the StAR and Fulbright schemes, Erasmus Mundus joint degrees and doctoral candidates.',
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'Norway sets no national amount: the institution sets the tuition for each programme and publishes it.',
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function unknownRecognition(reason: string, needs: ProfileField[]): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('costs'), needs };
}

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Norwegian admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'The general basis for admission is the Higher Education Entrance Qualification (GSU); for foreign education HK-dir publishes the GSU list with the requirements per country, and the institution adds language and programme-specific requirements. Check the GSU list entry for your country and the programme’s own requirements.',
    citation: citation('costs', 'Study in Norway: GSU list'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: NorwayContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'Samordna Opptak: application deadline for most applicants',
      date: `${year}-04-15`,
    },
    {
      intake: `${year}-autumn`,
      label: 'Samordna Opptak: results of the application are published',
      date: `${year}-07-20`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'Samordna Opptak',
      url: citation('deadlines').url,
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
        'Nationality is needed: EU/EEA and Swiss students need no study permit; everyone else does, and must show proof of funds.',
      citation: citation('costs'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss students do not need a study permit; register with the police or the municipality for stays over three months.',
      citation: citation('costs'),
    };
  }

  return {
    value: { required: true, fundsProof: money(LIVING_MONTH, 'month') },
    reason: `Students from outside the EU/EEA/Switzerland must apply for a study permit to UDI and document living costs of at least NOK ${nok(LIVING_MONTH)} per month, NOK ${nok(LIVING_YEAR)} for 2026-27. UK citizens are treated like other non-EU/EEA citizens.`,
    citation: citation('costs', 'Study in Norway: living costs 2026-27'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'English for English-taught programmes and documented proficiency in a Nordic language for Norwegian-taught programmes; the institution sets the accepted test and score.',
    reason:
      'Norway sets no single national test score: Study in Norway states that Norwegian-taught courses require proficiency in a Nordic language and that applicants must document their English language skills, and each institution publishes the level it accepts.',
    citation: citation('costs'),
  };
}

// ---------- entry point ----------

/** Deterministic Norwegian country rules. Always answers for NO. */
export function evaluateNorway(profile: Profile, ctx: NorwayContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'NO',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

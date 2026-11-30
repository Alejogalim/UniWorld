/**
 * Netherlands country rules (plan 44, W2.D). Pure functions over the statutory
 * tuition fee, the Studielink deadlines and the Nuffic/IND facts.
 *
 * Every number below was read on the primary source on 2026-11-30 and stored
 * with its `effectiveYear` (2026 = academic year 2026/27, the cycle the app is
 * being built for). Re-check yearly: the statutory fee and the IND study norm
 * both change on 1 January.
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
import { normalizeText } from '../normalize';

export interface NetherlandsContext {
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
  | 'feesEligibility'
  | 'deadlines'
  | 'recognition'
  | 'ib'
  | 'uk'
  | 'us'
  | 'dutch'
  | 'visa'
  | 'funds'
  | 'language';

const SOURCES: Record<SourceKey, Source> = {
  // DUO: "In the 2026-2027 academic year, the statutory tuition fees are €2.694,-."
  fees: { url: 'https://duo.nl/particulier/tuition-fees.jsp', effectiveYear: EFFECTIVE_YEAR },
  // Study in NL: the three statutory-fee conditions and the institutional range.
  feesEligibility: {
    url: 'https://www.studyinnl.org/finances/tuition-fees',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Studielink: 15 January for numerus fixus, 1 May for all other programmes.
  deadlines: {
    url: 'https://info.studielink.nl/en/how-to-use-studielink/make-sure-you-are-on-time',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Nuffic: institutions decide admission; a credential evaluation is advice, not binding.
  recognition: {
    url: 'https://www.nuffic.nl/en/study-and-work-in-the-netherlands/applying-for-a-credential-evaluation',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Nuffic: "We compare a Diploma of the International Baccalaureate with a VWO diploma."
  ib: {
    url: 'https://www.nuffic.nl/en/education-systems/international-baccalaureate/secondary-education',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Nuffic: GCSEs in 3 subjects + 3 A levels at A*–C (6 subjects) = a VWO diploma.
  uk: {
    url: 'https://www.nuffic.nl/en/education-systems/united-kingdom-england-wales-and-northern-ireland/level-of-diplomas',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Nuffic: a US High School Diploma is "usually a HAVO diploma, but at least a
  // VMBO-T diploma and at most a VWO diploma".
  us: {
    url: 'https://www.nuffic.nl/en/education-systems/united-states/level-of-diplomas',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Nuffic: HAVO is NLQF 4; VWO is NLQF 4+.
  dutch: {
    url: 'https://www.nuffic.nl/en/education-systems/the-netherlands/level-of-dutch-diplomas',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // IND: only the institution can apply; MVV and residence permit are requested together.
  visa: {
    url: 'https://ind.nl/en/residence-permits/study/student-residence-permit-for-university-or-higher-professional-education',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // IND study amounts 2026: hbo/university €1,130.77 per month.
  funds: {
    url: 'https://ind.nl/en/required-amounts-income-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in NL: "Required scores — check with your institution of choice what
  // test scores are required": there is no national language floor.
  language: {
    url: 'https://www.studyinnl.org/plan-your-stay/admission-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Statutory tuition fee for 2026/27 (DUO). */
const STATUTORY_FEE = 2694;
/** IND study norm 2026 for hbo/university, per month; the year is 12 × this. */
const STUDY_NORM_MONTH = 1130.77;
/** IND application cost for MVV + student residence permit, paid via the institution. */
const PERMIT_FEE = 254;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};
/** Nationalities that pay the statutory fee: EU/EEA, Switzerland and Suriname. */
const STATUTORY_NATIONALITIES: Record<string, true> = { ...EU_EEA_CH, SR: true };

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

const eur = (amount: number): string => amount.toLocaleString('en-GB');

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'EUR', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? (profile.citizenship ? [profile.citizenship] : []);
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: NetherlandsContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Intake year of the next cycle: 1 May is the last national deadline of a cycle. */
function resolveIntakeYear(profile: Profile, ctx: NetherlandsContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 4, 1) ? year + 1 : year;
}

// ---------- fees ----------

function feeVerdicts(
  profile: Profile,
): { feeStatus: RuleVerdict<FeeStatus>; defaultFee: RuleVerdict<Money | null> } {
  const nats = nationalities(profile);

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed: the statutory fee applies to Dutch, EU/EEA, Swiss and Surinamese nationals (or holders of a qualifying Dutch residence permit).',
        citation: citation('feesEligibility'),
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

  const eligibleNationality = nats.some((code) => STATUTORY_NATIONALITIES[code] === true);

  if (!eligibleNationality) {
    return {
      feeStatus: {
        value: 'international',
        reason:
          'Institutional fee: a non-EU/EEA nationality without a qualifying Dutch residence permit pays the rate the institution sets (bachelor’s typically €9,000–20,000 per year). Holders of permit types II–V, EU long-term resident, EU Blue Card or a study-finance-entitling type I permit do pay the statutory fee; the profile has no residence-permit field, so confirm your permit with the institution.',
        citation: citation('feesEligibility'),
      },
      defaultFee: {
        value: null,
        reason:
          'Institutions publish the institutional rate per programme; there is no national default.',
        citation: citation('feesEligibility'),
      },
    };
  }

  if (profile.priorDegree === true) {
    return {
      feeStatus: {
        value: 'international',
        reason:
          'You already hold a publicly funded degree at this level, so the statutory fee is closed and you pay the institutional rate. Exceptions: a first degree in healthcare or education after another degree, or a second programme started without interruption while still enrolled in the first.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason: 'Institutions publish the institutional rate per programme.',
        citation: citation('fees'),
      },
    };
  }

  const priorNote =
    profile.priorDegree === undefined
      ? ' The profile does not record a prior degree; if you already hold a publicly funded degree at this level the institutional rate applies instead.'
      : '';

  return {
    feeStatus: {
      value: 'statutory',
      reason: `EU/EEA, Swiss and Surinamese nationals (and Dutch nationals) pay the statutory fee when they do not already hold a publicly funded degree at the same level.${priorNote}`,
      citation: citation('feesEligibility'),
    },
    defaultFee: {
      value: money(STATUTORY_FEE, 'year'),
      reason: `The statutory tuition fee for 2026/27 is €${eur(STATUTORY_FEE)} per year.`,
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function unknownRecognition(
  reason: string,
  needs: ProfileField[],
): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('recognition'), needs };
}

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Dutch admission.',
      ['diploma'],
    );
  }

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'Nuffic compares the IB Diploma to a VWO diploma, the Dutch pre-university diploma, so it generally meets the entry level. Dutch institutions decide admission themselves and many set subject requirements (e.g. mathematics or a science at Higher Level) or select on numerus fixus — check the programme.',
      citation: citation('ib', 'Nuffic IB Diploma = VWO'),
    };
  }

  if (diploma.kind === 'A_LEVELS') {
    return {
      value: 'direct',
      reason:
        'Nuffic compares GCSEs in three subjects plus three A levels at A*–C (six subjects in total) to a VWO diploma. Institutions decide admission and set the subject requirements per programme.',
      citation: citation('uk', 'Nuffic: 3 A levels + GCSEs = VWO'),
    };
  }

  if (diploma.kind === 'US_HSD' || diploma.kind === 'AP') {
    return {
      value: 'unknown',
      reason:
        'Nuffic compares a US High School Diploma to a HAVO diploma usually (at least VMBO-T, at most VWO), so it is not normally VWO-equivalent and AP exams are not a school-leaving diploma. Dutch institutions decide admission and may accept the HSD with AP exams or college coursework — ask the institution.',
      citation: citation('us', 'Nuffic: HSD usually HAVO'),
    };
  }

  const country = (diploma.country ?? '').toUpperCase();
  if (country === 'NL') {
    const name = normalizeText(diploma.name ?? '');
    if (/vwo|voorbereidend wetenschappelijk/.test(name)) {
      return {
        value: 'direct',
        reason:
          'A Dutch VWO diploma is the pre-university diploma (NLQF 4+) that admits to research universities (WO); each programme still sets subject requirements.',
        citation: citation('dutch', 'VWO = NLQF 4+'),
      };
    }
    if (/havo/.test(name)) {
      return {
        value: 'unknown',
        reason:
          'A HAVO diploma sits at NLQF level 4, below VWO (4+): it admits to universities of applied sciences (HBO), not automatically to research universities (WO). Ask the institution whether the programme admits HAVO holders.',
        citation: citation('dutch', 'HAVO = NLQF 4, VWO = 4+'),
      };
    }
    return unknownRecognition(
      diploma.name
        ? `Unrecognised Dutch diploma "${diploma.name}". Tell us whether it is VWO or HAVO.`
        : 'Tell us which Dutch diploma you hold (VWO or HAVO).',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason: `Dutch institutions assess foreign diplomas (${country || 'country unknown'}) themselves; Nuffic’s credential evaluation through IDW compares it to a Dutch diploma but is advice, not a binding admission decision. Check the programme’s diploma requirement.`,
    citation: citation('recognition'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: NetherlandsContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'Studielink: numerus fixus programmes',
      date: `${year}-01-15`,
    },
    {
      intake: `${year}-autumn`,
      label: 'Studielink: all other bachelor programmes (right to be admitted if requirements are met)',
      date: `${year}-05-01`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'Studielink',
      url: SOURCES.deadlines.url,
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
        'Nationality is needed: EU/EEA/Swiss nationals need no MVV or residence permit for study; everyone else does.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA/Swiss nationals do not need an MVV or a student residence permit for study in the Netherlands (register with the municipality instead).',
      citation: citation('visa'),
    };
  }

  return {
    value: {
      required: true,
      fundsProof: money(STUDY_NORM_MONTH, 'month'),
    },
    reason: `Non-EU/EEA students need an MVV and a student residence permit; only the institution can apply, and it requests both at once (application cost €${eur(PERMIT_FEE)}). Proof of funds is the IND study norm of €${eur(STUDY_NORM_MONTH)} per month for hbo/university (€${eur(STUDY_NORM_MONTH * 12)} for a year).`,
    citation: citation('funds', 'IND study amounts 2026'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'The Netherlands sets no national language floor: Dutch-taught programmes usually ask for NT2 or an institutional Dutch test, and English-taught programmes set IELTS/TOEFL per programme with institutional exemptions — Study in NL lists the accepted tests and says to check the required scores with the institution. There is no national rule to cite — check the programme.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

/** Deterministic Dutch country rules. Always answers for NL. */
export function evaluateNetherlands(
  profile: Profile,
  ctx: NetherlandsContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'NL',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

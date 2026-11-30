/**
 * Canada country rules (plan 44, W2.D). Citizens and permanent residents pay
 * provincial domestic rates; study-permit holders pay the international rate
 * that each province and institution sets. The study permit itself is federal
 * and deterministic: proof of funds, the PAL/TAL (or Quebec CAQ), biometrics.
 *
 * Sources read on 2026-11-30: IRCC for the study permit, funds, PAL/TAL and
 * biometrics pages; the Government of Quebec for the CAQ cost-of-living amount
 * and the language of instruction; EduCanada and Universities Canada (Statistics
 * Canada data) for the tuition structure; OUAC for the Ontario dates; WES for
 * foreign credential evaluation.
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
import { normalizeText } from '../normalize';

export interface CanadaContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
  /** "Quebec"/"QC" switches the CAQ funds amount and the French-language note. */
  province?: string;
  /** Shared context field; "Quebec" is also read here. */
  region?: string;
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
  | 'ouac'
  | 'ouac105'
  | 'visa'
  | 'funds'
  | 'quebecCosts'
  | 'language'
  | 'quebecLanguage';

const SOURCES: Record<SourceKey, Source> = {
  // EduCanada: tuition depends on level, programme and school; average international
  // undergraduate tuition is CAD 41,746 for 2026 (Statistics Canada).
  fees: {
    url: 'https://www.educanada.ca/programs-programmes/education_cost-cout_education.aspx?lang=eng',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Universities Canada: 2026-27 domestic and international tuition by university,
  // sourced from Statistics Canada.
  domesticFees: {
    url: 'https://univcan.ca/about-universities-canada/facts-and-stats/tuition-fees-by-university/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // EduCanada: each school has its own admission requirements and assesses credentials.
  recognition: {
    url: 'https://www.educanada.ca/study-plan-etudes/before-avant/apply-school_canada_demande-ecole.aspx?lang=eng',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // OUAC 2026-2027 schedule: 15 January 2027 for Ontario high school (Group A).
  ouac: {
    url: 'https://guidance.ouac.on.ca/resources/schedule-of-dates/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // OUAC 105 guide (Group B: out-of-province and international applicants).
  ouac105: {
    url: 'https://www.ouac.on.ca/guide/105-guide',
    effectiveYear: EFFECTIVE_YEAR,
  },
  visa: {
    url: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit.html',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // IRCC: for applications on or after 1 September 2026 a single applicant needs
  // CAD 23,448 for living costs outside Quebec (tuition and transport excluded).
  funds: {
    url: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit/get-documents/financial-support.html',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'PAL/TAL: https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit/get-documents/provincial-attestation-letter.html; biometrics: https://www.canada.ca/en/immigration-refugees-citizenship/services/biometrics.html',
  },
  // Quebec: CAD 24,617 for one person applying as of 1 January 2026.
  quebecCosts: {
    url: 'https://www.quebec.ca/en/education/study-quebec/required-conditions/costs-studies',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // IRCC document list for a study permit: no language test is required.
  language: {
    url: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit/get-documents.html',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Quebec: instruction may be in French or English depending on the institution.
  quebecLanguage: {
    url: 'https://www.quebec.ca/en/education/study-quebec/education-system',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Study-permit processing fee, in CAD (IRCC guide 5269). */
const STUDY_PERMIT_FEE = 150;
/** Biometrics fee per person, in CAD (IRCC). */
const BIOMETRICS_FEE = 85;
/** IRCC living-cost requirement outside Quebec, in CAD per year (from 2026-09-01). */
const LIVING_COSTS = 23448;
/** Quebec CAQ living-cost requirement, in CAD per year (from 2026-01-01). */
const QUEBEC_LIVING_COSTS = 24617;

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'CAD', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? (profile.citizenship ? [profile.citizenship] : []);
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: CanadaContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Canadian intake year. The OUAC Group A date is 15 January of the entry year. */
function resolveIntakeYear(profile: Profile, ctx: CanadaContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 0, 15) ? year + 1 : year;
}

function isQuebec(ctx: CanadaContext): boolean {
  for (const value of [ctx.province, ctx.region]) {
    if (!value) continue;
    const text = normalizeText(value);
    if (text === 'quebec' || text === 'qc' || text === 'québec') return true;
  }
  return false;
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
          'Nationality decides the fee class: Canadian citizens and permanent residents pay the provincial domestic rate, while study-permit holders pay the international rate set by the province and institution.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality is known; the amount is always set by the province and institution.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
    };
  }

  if (nats.includes('CA')) {
    return {
      feeStatus: {
        value: 'home',
        reason:
          'Canadian citizens and permanent residents pay the domestic rate. Tuition is set by the province and the institution, and Quebec’s rates and fee rules differ from the rest of Canada.',
        citation: citation('domesticFees'),
      },
      defaultFee: {
        value: null,
        reason:
          'There is no national domestic fee: Universities Canada’s 2026-27 table ranges from about CAD 3,000 to CAD 12,986 for an arts and humanities undergraduate year, by university and province. Check the university’s fee page.',
        citation: citation('domesticFees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason:
        'Non-Canadians study on a study permit and pay the international rate, which each province and institution sets: a study permit does not make you a domestic student. Canadian permanent residents are domestic even with another nationality, but the profile records nationality only. International undergraduate tuition averaged about CAD 41,746 in 2026.',
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'The international fee is set per province, institution and programme — for 2026-27 the Universities Canada table ranges from about CAD 11,314 to CAD 66,110 for an arts and humanities undergraduate year. Check the university’s international fee page.',
      citation: citation('domesticFees'),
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
        'Add your school-leaving diploma (kind, country, name) to check Canadian entry. Each university assesses credentials itself; there is no national recognition database.',
      citation: citation('recognition'),
      needs: ['diploma'],
    };
  }

  const kind = diploma.kind;
  const country = (diploma.country ?? '').trim().toUpperCase();

  if (kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'Canadian universities accept the IB Diploma and set their own subject, grade and transfer-credit rules. Admission is the university’s decision, so check its IB page.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'NATIONAL' && country === 'CA') {
    return {
      value: 'direct',
      reason:
        'A Canadian provincial high school diploma is the domestic entry credential. Each province and university sets course prerequisites and grade averages, and Ontario applicants apply through OUAC.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'US_HSD' || kind === 'AP' || kind === 'EUROPEAN_BAC' || kind === 'A_LEVELS') {
    return {
      value: 'unknown',
      reason: `Canadian universities assess a ${kind === 'AP' ? 'US AP record' : 'foreign secondary credential'} themselves and set their own equivalence and grade requirements. A WES or IQAS educational credential assessment (ECA) is commonly requested to explain the Canadian equivalence, but admission stays the university’s decision.`,
      citation: citation('recognition'),
    };
  }

  return {
    value: 'unknown',
    reason: `Canadian universities assess a foreign secondary diploma (${diploma.country || 'country unknown'}) themselves. A WES or IQAS educational credential assessment (ECA) is commonly requested to explain the Canadian equivalence; there is no national recognition database, and the university decides admission.`,
    citation: citation('recognition'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: CanadaContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'OUAC 101 / Group A (Ontario high school): application deadline',
      date: `${year}-01-15`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'OUAC 101 / Group A (Ontario high school applicants)',
      url: SOURCES.ouac.url,
      deadlines,
    },
    {
      name: 'OUAC 105 / Group B (out-of-province and international applicants; universities set their own deadlines)',
      url: SOURCES.ouac105.url,
      deadlines: [],
    },
    {
      name: 'Direct to the university outside Ontario',
      url: SOURCES.recognition.url,
      deadlines: [],
    },
  ];
}

// ---------- visa and language ----------

function visaVerdict(profile: Profile, ctx: CanadaContext): RuleVerdict<{ required: boolean | null; fundsProof?: Money }> {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      value: { required: null },
      reason:
        'Nationality is needed: Canadian citizens and permanent residents do not need a study permit; everyone else generally does.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.includes('CA')) {
    return {
      value: { required: false },
      reason:
        'Canadian citizens and permanent residents do not need a study permit. Permanent residents should carry their PR card or confirmation of permanent residence when travelling.',
      citation: citation('visa'),
    };
  }

  const quebec = isQuebec(ctx);
  const living = quebec ? QUEBEC_LIVING_COSTS : LIVING_COSTS;
  const place = quebec ? 'Quebec (CAQ amount)' : 'outside Quebec';
  return {
    value: { required: true, fundsProof: money(living, 'year') },
    reason: `A study permit needs a letter of acceptance from a designated learning institution, a provincial or territorial attestation letter (PAL/TAL) in most cases, and proof of funds for the first year: tuition, transport and CAD ${living.toLocaleString('en-CA')} for living costs ${place}. A degree-granting master’s or doctoral programme at a public DLI is exempt from the PAL/TAL from 1 January 2026; Quebec issues a CAQ instead. The permit fee is CAD ${STUDY_PERMIT_FEE.toLocaleString('en-CA')} and biometrics cost CAD ${BIOMETRICS_FEE.toLocaleString('en-CA')} (US nationals are exempt from biometrics).`,
    citation: citation(quebec ? 'quebecCosts' : 'funds'),
  };
}

function languageFloorVerdict(ctx: CanadaContext): RuleVerdict<string | null> {
  const quebec = isQuebec(ctx);
  if (quebec) {
    return {
      value: null,
      reason:
        'There is no federal language test for a study permit; the institution sets its admission requirement. In Quebec, instruction may be given in French or English depending on the institution, and French-taught programmes require French proficiency at the level the institution sets.',
      citation: citation('quebecLanguage'),
    };
  }

  return {
    value: null,
    reason:
      'There is no language test in the federal study-permit document list: institutions set their own IELTS, TOEFL or Duolingo requirement and their own exemptions (for example English-medium schooling). Quebec is the exception to watch — instruction there may be French or English depending on the institution.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

/** Deterministic Canadian country rules. Always answers for CA. */
export function evaluateCanada(profile: Profile, ctx: CanadaContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'CA',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile, ctx),
    languageFloor: languageFloorVerdict(ctx),
  };
}

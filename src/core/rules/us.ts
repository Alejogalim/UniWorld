/**
 * United States country rules (plan 44, W2.D). There is no national fee,
 * recognition or language rule: the federal government sets the F-1 mechanics
 * and each university sets tuition, admission and English requirements. The
 * engine therefore answers the deterministic part — domestic vs international,
 * the F-1 documents and the typical Common App cycle — and refuses to invent a
 * dollar amount.
 *
 * Sources read on 2026-11-30: the University of Illinois residency FAQ for the
 * F-1/in-state rule, Study in the States (DHS) for financial ability, ICE for
 * the I-901 SEVIS fee, the Common App 2026-27 requirements grid for per-college
 * deadlines and English policies, and NACES for foreign credential evaluation.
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

export interface UnitedStatesContext {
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
  | 'recognition'
  | 'naces'
  | 'route'
  | 'grid'
  | 'funds'
  | 'sevis'
  | 'educationUsa';

const SOURCES: Record<SourceKey, Source> = {
  // University of Illinois: "I will be enrolling with an F-1 visa. May I qualify
  // for in-state tuition?" — "You are not eligible for in-state tuition."
  fees: {
    url: 'https://www.uaps.uillinois.edu/student_programs/residency_information/faq_about_in-state_and_out-of-state_residency',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'University of Illinois residency FAQ, question 29',
  },
  // Common App: the high school transcript is the first-year application record.
  recognition: {
    url: 'https://www.commonapp.org/apply/first-year-students',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // NACES: member organizations assess non-US credentials for US institutions.
  naces: { url: 'https://naces.org/', effectiveYear: EFFECTIVE_YEAR },
  route: {
    url: 'https://www.commonapp.org/apply/first-year-students',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Common App 2026-27 requirements grid: deadlines, fees, English policy per college.
  grid: {
    url: 'https://content.commonapp.org/Files/ReqGrid.pdf',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Common App 2026-27 first-year requirements grid, updated 2026-09-25',
  },
  // DHS: proof of funds covering tuition, books, living expenses and travel.
  funds: {
    url: 'https://studyinthestates.dhs.gov/students/prepare/financial-ability',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // ICE: the I-901 SEVIS fee for F and M visa applicants is US$350.
  sevis: { url: 'https://www.ice.gov/sevis/i901', effectiveYear: EFFECTIVE_YEAR },
  educationUsa: {
    url: 'https://educationusa.state.gov/',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** I-901 SEVIS fee for an F-1 applicant, in USD (ICE, current schedule). */
const SEVIS_FEE = 350;

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? (profile.citizenship ? [profile.citizenship] : []);
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function todayDate(ctx: UnitedStatesContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Next fall intake. The Common App cycle effectively closes with January decisions. */
function resolveIntakeYear(profile: Profile, ctx: UnitedStatesContext): number {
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
          'Nationality decides whether you are a domestic or an international applicant: US citizens and permanent residents are domestic, while non-US nationals studying on F-1 are international and do not qualify for a state’s in-state rate.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality is known; the amount is always set by the university.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
    };
  }

  if (nats.includes('US')) {
    return {
      feeStatus: {
        value: 'home',
        reason:
          'US citizens and permanent residents are domestic applicants. In-state tuition is a state-residency question, not a nationality one: a public university charges it only to students who meet that state’s domicile rules (commonly 12 months’ residence for a purpose other than study), while private universities charge one rate. The profile has no US state field, so confirm the state rule with each university.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason:
          'Tuition is set by each university and, at a public university, by whether you qualify for that state’s resident rate. There is no national figure, so check the university’s cost page.',
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason:
        'Non-US nationals are international applicants unless they hold US permanent resident status (a green card), which the profile does not record. F-1 status does not by itself give in-state residency: Illinois states plainly that an F-1 holder is not eligible for in-state tuition, and each state sets its own domicile rules, so public universities charge non-resident, out-of-state or separate international rates and private universities charge a single rate. International students are also not eligible for US federal financial aid.',
      citation: citation('fees', 'University of Illinois residency FAQ, question 29'),
    },
    defaultFee: {
      value: null,
      reason:
        'The fee is set by each university — and at a public university by the non-resident or international rate for that state — so there is no national figure. Check the university’s cost of attendance page.',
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
        'Add your school-leaving diploma (kind, country, name) to check US entry. A US high school diploma is the direct domestic credential; foreign secondary diplomas are usually assessed by the university, often through a NACES member.',
      citation: citation('recognition'),
      needs: ['diploma'],
    };
  }

  const kind = diploma.kind;
  const country = (diploma.country ?? '').trim().toUpperCase();

  if (kind === 'US_HSD' || (kind === 'NATIONAL' && country === 'US')) {
    return {
      value: 'direct',
      reason:
        'A US high school diploma is the standard domestic secondary credential. Each university sets its own course, grade and test requirements, and selective universities also read essays, activities and recommendations.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'US universities accept the IB Diploma as a secondary school credential and many award credit or advanced placement for higher-level subjects. Admission and credit rules are set by each university, so check its IB policy.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'AP') {
    return {
      value: 'unknown',
      reason:
        'AP exams are credit and placement assets, not a school-leaving diploma: you still need a high school diploma (US or foreign) and each university sets its own AP score and credit policy. Check the university’s AP credit table.',
      citation: citation('recognition'),
    };
  }

  if (kind === 'EUROPEAN_BAC') {
    return {
      value: 'unknown',
      reason:
        'US universities assess the European Baccalaureate individually, and some ask for a credential evaluation. Admission and credit stay the university’s decision; check its international-admissions page.',
      citation: citation('naces'),
    };
  }

  return {
    value: 'unknown',
    reason: `US universities assess a foreign secondary diploma (${diploma.country || 'country unknown'}) themselves, and many ask for a course-by-course evaluation from a NACES member such as WES before or during admission. The evaluation explains the US equivalence; the university decides admission.`,
    citation: citation('naces', 'NACES member credential evaluation'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: UnitedStatesContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'Common App: typical Early Action / Early Decision deadline (set by each university)',
      date: `${year - 1}-11-01`,
    },
    {
      intake: `${year}-autumn`,
      label: 'Common App: typical Regular Decision deadline (1–15 January; set by each university)',
      date: `${year}-01-15`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'Common App',
      url: SOURCES.route.url,
      deadlines,
    },
    {
      name: 'Coalition Application',
      url: 'https://www.coalitionforcollegeaccess.org/',
      deadlines: [],
    },
    {
      name: 'Direct to the university (no national portal)',
      url: SOURCES.educationUsa.url,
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
        'Nationality is needed: US citizens and permanent residents do not need an F-1 visa; everyone else needs F-1 status (or J-1/M-1 for exchange or vocational study).',
      citation: citation('funds'),
      needs: ['nationalities'],
    };
  }

  if (nats.includes('US')) {
    return {
      value: { required: false },
      reason: 'US citizens and permanent residents do not need an F-1 student visa to study in the United States.',
      citation: citation('funds'),
    };
  }

  return {
    value: { required: true },
    reason: `F-1 status needs an I-20 from a SEVP-certified school, the I-901 SEVIS fee of US$${SEVIS_FEE.toLocaleString('en-US')}, a DS-160 visa application, and evidence that you or a sponsor can cover tuition, books, living expenses and travel for the period of study. The amount is set by the school’s cost of attendance, so no national funds figure exists; the I-20 is issued only after the school checks your funds. Canadian citizens do not need a visa stamp but still need F-1 status, an I-20 and the SEVIS fee.`,
    citation: citation('sevis'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'There is no federal English requirement for admission. Each university sets its own TOEFL, IELTS or Duolingo threshold and its own exemptions (US citizens and permanent residents, English-medium schooling, and sometimes SAT/ACT evidence); the Common App grid lists each college’s policy. A visa interview does not test English.',
    citation: citation('grid', 'Common App 2026-27 requirements grid: English proficiency column'),
  };
}

// ---------- entry point ----------

/** Deterministic US country rules. Always answers for US. */
export function evaluateUnitedStates(
  profile: Profile,
  ctx: UnitedStatesContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'US',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

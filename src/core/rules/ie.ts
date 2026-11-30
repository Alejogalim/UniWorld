/**
 * Ireland country rules (plan 44, W2.D). The Free Fees Initiative is a function
 * of nationality, residence history and whether this is a first undergraduate
 * course; the student contribution is national, tuition itself is not charged
 * on eligible courses. Amounts and dates read on 2026-11-30.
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

export interface IrelandContext {
  /** Free fees apply to publicly funded institutions only. */
  institution?: 'public' | 'private';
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
  | 'heaFees'
  | 'feesChange'
  | 'cao'
  | 'caoLeavingCert'
  | 'caoGce'
  | 'caoOther'
  | 'qqi'
  | 'visa'
  | 'english';

const SOURCES: Record<SourceKey, Source> = {
  // HEA: "students who are eligible for the Free Fees Initiative are required to
  // pay a student contribution charge of €2,350 per year (2026/27 academic year)".
  heaFees: {
    url: 'https://hea.ie/funding-governance-performance/funding/student-finance/course-fees/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Citizens Information (edited 15 October 2026): Budget 2027 cut the
  // contribution permanently from €2,500 to €2,350 and refunds €150 to 2026/27 payers.
  feesChange: {
    url: 'https://www.citizensinformation.ie/en/education/third-level-education/fees-and-supports-for-third-level-education/fees/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  cao: {
    url: 'https://handbook.cao.ie/page/timetable-of-events-2027',
    effectiveYear: EFFECTIVE_YEAR,
  },
  caoLeavingCert: {
    url: 'https://www.cao.ie/index.php?page=scoring&s=lce',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // CAO: "The Higher Education Institutions determine how qualifications are
  // evaluated, not CAO" — the GCE/GCSE points table is the agreed HEI approach.
  caoGce: {
    url: 'https://www.cao.ie/index.php?page=scoring&s=gce',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // CAO: "Other School Leaving qualifications are assessed directly by the
  // Higher Education Institutions (HEIs)" — includes the IB.
  caoOther: {
    url: 'https://www2.cao.ie/downloads/documents/2026/infosheets/OSL_infosheet_2026.pdf',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // NARIC Ireland (hosted by QQI) issues comparability statements; HEIs decide.
  qqi: {
    url: 'https://www.qqi.ie/recognition-of-foreign-qualifications',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // ISD: non-EEA/non-Swiss students need a letter of enrolment, paid fees, a
  // visa where required and registration for stays over 90 days.
  visa: {
    url: 'https://www.irishimmigration.ie/coming-to-study-in-ireland/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // ISD minimum English standards for study visas (page last updated 16 Sept 2024).
  english: {
    url: 'https://www.irishimmigration.ie/coming-to-study-in-ireland/english-language-requirements-for-study-visas/',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Student contribution 2026/27 after the Budget 2027 change (HEA). */
const STUDENT_CONTRIBUTION = 2350;
/** Rate before the €150 reduction, refunded to students who already paid. */
const CONTRIBUTION_BEFORE_BUDGET_2027 = 2500;

const EEA_CH_UK: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true, GB: true,
};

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

function todayDate(ctx: IrelandContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Intake year of the next cycle: 1 February is the normal CAO closing date. */
function resolveIntakeYear(profile: Profile, ctx: IrelandContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 1, 1) ? year + 1 : year;
}

// ---------- fees ----------

function feeVerdicts(profile: Profile, ctx: IrelandContext): {
  feeStatus: RuleVerdict<FeeStatus>;
  defaultFee: RuleVerdict<Money | null>;
} {
  const nats = nationalities(profile);

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality and residence decide free fees: you need the nationality of an EU/EEA state, Switzerland or the UK, and three of the last five years of residence in that area.',
        citation: citation('heaFees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality and residence are known.',
        citation: citation('heaFees'),
        needs: ['nationalities'],
      },
    };
  }

  const eligibleNationality = nats.some((code) => EEA_CH_UK[code] === true);

  if (!eligibleNationality) {
    return {
      feeStatus: {
        value: 'international',
        reason:
          'Free fees and the EU fee rate are limited to EU/EEA, Swiss and UK nationals (and a short list of immigration categories such as refugees). Non-EEA nationals pay the non-EU rate the institution sets, even if they have lived in Ireland; naturalising before entry changes this.',
        citation: citation('heaFees'),
      },
      defaultFee: {
        value: null,
        reason: 'Institutions set the non-EU rate per programme; there is no national default.',
        citation: citation('heaFees'),
      },
    };
  }

  const residence = (profile.residence ?? '').toUpperCase();
  if (!residence) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Free fees also need at least three of the five years before entry spent in an EU/EEA state, Switzerland or the UK. Tell us where you live.',
        citation: citation('heaFees'),
        needs: ['residence'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once the country of residence is known.',
        citation: citation('heaFees'),
        needs: ['residence'],
      },
    };
  }

  if (ctx.institution === 'private') {
    return {
      feeStatus: {
        value: 'eu',
        reason:
          'Free fees do not apply to private colleges, even QQI-approved ones; the college sets its own fee, and EU/EEA/Swiss/UK nationals may qualify for its EU rate.',
        citation: citation('heaFees'),
      },
      defaultFee: {
        value: null,
        reason: 'Private colleges publish their own fee per programme.',
        citation: citation('heaFees'),
      },
    };
  }

  if (profile.priorDegree === true) {
    return {
      feeStatus: {
        value: 'eu',
        reason:
          'Free fees are for a first full-time undergraduate course: a second undergraduate course is not covered. Exceptions: holders of a Level 6 or Level 7 award progressing to a Level 8 course, and students returning to an approved course at the same level after a break of at least five years. Without free fees you pay the institution’s EU rate (or its non-EU rate if you do not qualify for that).',
        citation: citation('heaFees'),
      },
      defaultFee: {
        value: null,
        reason: 'Institutions set the EU fee rate per programme.',
        citation: citation('heaFees'),
      },
    };
  }

  const residentInArea = EEA_CH_UK[residence] === true;
  const years = profile.residenceYears;

  if (residentInArea && years === undefined) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'You have the right nationality; free fees also need three of the last five years of residence in the EU/EEA, Switzerland or the UK. The profile does not record how long you have lived there.',
        citation: citation('heaFees'),
        needs: ['residenceYears'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once the years of residence in the EU/EEA/CH/UK are known.',
        citation: citation('heaFees'),
        needs: ['residenceYears'],
      },
    };
  }

  if (residentInArea && years !== undefined && years >= 3) {
    return {
      feeStatus: {
        value: 'exempt',
        reason:
          'Free Fees Initiative: your nationality and your residence (three of the last five years in the EU/EEA, Switzerland or the UK) qualify, and this is a first full-time undergraduate course at a publicly funded institution, so the State pays the tuition. You still pay the student contribution.',
        citation: citation('heaFees'),
      },
      defaultFee: {
        value: money(STUDENT_CONTRIBUTION, 'year'),
        reason: `The student contribution is €${eur(STUDENT_CONTRIBUTION)} for 2026/27, permanently reduced from €${eur(CONTRIBUTION_BEFORE_BUDGET_2027)} by Budget 2027 (students who already paid €${eur(CONTRIBUTION_BEFORE_BUDGET_2027)} get a €150 refund).`,
        citation: citation('feesChange', 'Budget 2027 reduction'),
      },
    };
  }

  const residenceDetail = residentInArea
    ? `the profile records ${years} ${years === 1 ? 'year' : 'years'} there`
    : `the profile records your residence in ${residence}, outside the EU/EEA, Switzerland and the UK`;
  return {
    feeStatus: {
      value: 'eu',
      reason: `Free fees need three of the five years before entry in the EU/EEA, Switzerland or the UK, and ${residenceDetail}, so tuition is not covered. As an EU/EEA/Swiss/UK national you should qualify for the institution’s EU fee rate rather than the non-EU rate — confirm with the college, and note that EEA residence earlier in the five-year window also counts.`,
      citation: citation('heaFees'),
    },
    defaultFee: {
      value: null,
      reason: 'Institutions set the EU fee rate per programme; there is no national default.',
      citation: citation('heaFees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return {
      value: 'unknown',
      reason: 'Add your school-leaving diploma (kind, country, name) to check Irish entry.',
      citation: citation('caoOther'),
      needs: ['diploma'],
    };
  }

  const country = (diploma.country ?? '').toUpperCase();

  if (diploma.kind === 'NATIONAL' && country === 'IE') {
    return {
      value: 'direct',
      reason:
        'The Irish Leaving Certificate is the standard school-leaving qualification for CAO entry; each course sets its own subject and grade requirements and points threshold.',
      citation: citation('caoLeavingCert'),
    };
  }

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'The IB Diploma is an accepted school-leaving route through CAO: IB candidates release their results to CAO, and the higher education institutions — not CAO — assess and score them. Each course sets its own IB points and subject requirements.',
      citation: citation('caoOther', 'CAO other school-leaving applicants'),
    };
  }

  if (diploma.kind === 'A_LEVELS') {
    return {
      value: 'direct',
      reason:
        'CAO publishes the agreed A level/AS level points conversion used by the institutions (best four results, 25 bonus points for A level mathematics), so A levels give entry; each course sets its own subject requirements.',
      citation: citation('caoGce', 'CAO GCE/GCSE scoring'),
    };
  }

  if (diploma.kind === 'US_HSD' || diploma.kind === 'AP' || diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'unknown',
      reason:
        'This qualification falls under CAO’s “other school leaving” category: the higher education institutions assess it directly and set their own equivalence, so check the course’s published requirement. A NARIC Ireland comparability statement shows its level on the Irish framework but is advice, not an admission decision.',
      citation: citation('caoOther'),
    };
  }

  return {
    value: 'unknown',
    reason: `Irish higher education institutions decide how a foreign diploma (${country || 'country unknown'}) meets their entry requirements. NARIC Ireland (QQI) publishes a free comparability statement against the National Framework of Qualifications, but the institution decides admission.`,
    citation: citation('qqi'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: IrelandContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'CAO: online application opens',
      date: `${year - 1}-11-05`,
    },
    {
      intake: `${year}-autumn`,
      label: 'CAO: discounted €35 application fee closes',
      date: `${year}-01-20`,
    },
    {
      intake: `${year}-autumn`,
      label: 'CAO: normal closing date (€50 fee)',
      date: `${year}-02-01`,
    },
    {
      intake: `${year}-autumn`,
      label: 'CAO: late applications close',
      date: `${year}-05-01`,
    },
    {
      intake: `${year}-autumn`,
      label: 'CAO: Change of Mind closes',
      date: `${year}-07-01`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'CAO (Central Applications Office)',
      url: SOURCES.cao.url,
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
        'Nationality is needed: EU/EEA, Swiss and UK nationals need no study visa for Ireland; everyone else does unless they hold another permission.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EEA_CH_UK[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA, Swiss and UK nationals do not need a study visa for Ireland (EU free movement and the Common Travel Area with the UK).',
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true },
    reason:
      'Non-EEA/non-Swiss students need a letter of enrolment and paid fees, a study visa where their nationality requires one, and registration (Stamp 2) for stays over 90 days. Immigration Service Delivery publishes the funds evidence it expects.',
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: 'IELTS Academic 5.0',
    reason:
      'This is the visa floor only, for all courses other than second-level, foundation level or preparatory English: IELTS Academic 5.0, Duolingo 75, TOEFL iBT 61, PTE Academic 30, or an equivalent CEFR B2 test from the published table. The certificate must have been issued within 2 years of the course start date, and the college’s admission requirement is usually higher.',
    citation: citation('english'),
  };
}

// ---------- entry point ----------

/** Deterministic Irish country rules. Always answers for IE. */
export function evaluateIreland(profile: Profile, ctx: IrelandContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'IE',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

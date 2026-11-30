/**
 * United Kingdom country rules (plan 44, W2.D). Fee status is a function of
 * residence and immigration status, not nationality alone, so the engine asks
 * for `residence`/`residenceYears` and refuses to guess when settlement under
 * the EU Settlement Scheme (or ILR) decides the answer.
 *
 * Sources read on 2026-11-30: Commons Library briefings CBP-10708 (England),
 * CBP-10705 (Wales), CBP-10707 (Scotland), CBP-10706 (Northern Ireland) for the
 * 2026/27 caps and the residence rules; UCAS for the route and 2027 deadlines;
 * GOV.UK for the Student route's English and maintenance requirements.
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

export interface UnitedKingdomContext {
  /** Devolved nation or "London": "England" | "Scotland" | "Wales" | "Northern Ireland". */
  region?: string;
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
  | 'englandFees'
  | 'walesFees'
  | 'scotlandFees'
  | 'northernIrelandFees'
  | 'ucas'
  | 'ucasEntry'
  | 'english'
  | 'money'
  | 'enic'
  | 'studentVisa';

const SOURCES: Record<SourceKey, Source> = {
  englandFees: {
    url: 'https://commonslibrary.parliament.uk/research-briefings/cbp-10708/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  walesFees: {
    url: 'https://commonslibrary.parliament.uk/research-briefings/cbp-10705/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  scotlandFees: {
    url: 'https://commonslibrary.parliament.uk/research-briefings/cbp-10707/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  northernIrelandFees: {
    url: 'https://commonslibrary.parliament.uk/research-briefings/cbp-10706/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  ucas: {
    url: 'https://www.ucas.com/applying/applying-to-university/dates-and-deadlines-for-uni-applications',
    effectiveYear: EFFECTIVE_YEAR,
  },
  ucasEntry: {
    url: 'https://www.ucas.com/international/international-students/applying-to-university-as-an-international-student/entry-requirements-for-uk-courses',
    effectiveYear: EFFECTIVE_YEAR,
  },
  english: {
    url: 'https://www.gov.uk/student-visa/knowledge-of-english',
    effectiveYear: EFFECTIVE_YEAR,
  },
  money: { url: 'https://www.gov.uk/student-visa/money', effectiveYear: EFFECTIVE_YEAR },
  enic: { url: 'https://www.enic.org.uk/', effectiveYear: EFFECTIVE_YEAR },
  studentVisa: { url: 'https://www.gov.uk/student-visa', effectiveYear: EFFECTIVE_YEAR },
};

/** Home fee caps for 2026/27, per nation (Commons Library, July 2026). */
const ENGLAND_CAP = 9790;
const WALES_CAP = 9790;
/** Scotland: £1,820 for students ordinarily resident in Scotland; £9,790 rUK cap. */
const SCOTLAND_HOME_RATE = 1820;
const SCOTLAND_RUK_CAP = 9790;
/** Northern Ireland: £4,985 for NI-resident students; £9,790 for the rest of the UK. */
const NORTHERN_IRELAND_HOME_RATE = 4985;
const NORTHERN_IRELAND_RUK_CAP = 9790;

/** Student-route maintenance: per month, for up to 9 months. */
const LONDON_MONTHLY = 1570;
const OUTSIDE_LONDON_MONTHLY = 1203;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

/** GOV.UK: nationalities that do not need to prove English for the Student route. */
const ENGLISH_EXEMPT: Record<string, true> = {
  AG: true, AU: true, BS: true, BB: true, BZ: true, DM: true, GD: true, GY: true,
  IE: true, JM: true, MT: true, NZ: true, KN: true, LC: true, VC: true, TT: true,
  GB: true, US: true, CA: true,
  // GOV.UK lists "the British overseas territories" as a group; these are the
  // ISO codes of the territories with a resident population.
  AI: true, BM: true, VG: true, KY: true, FK: true, GI: true, MS: true, PN: true,
  SH: true, TC: true,
};

type Nation = 'england' | 'wales' | 'scotland' | 'northern ireland';

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

const gbp = (amount: number): string => `£${amount.toLocaleString('en-GB')}`;

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'GBP', period };
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? (profile.citizenship ? [profile.citizenship] : []);
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function nationOf(region: string | undefined): Nation | null {
  if (!region) return null;
  const value = normalizeText(region);
  if (value === 'england' || value === 'eng') return 'england';
  if (value === 'wales' || value === 'wls' || value === 'cymru') return 'wales';
  if (value === 'scotland' || value === 'sct') return 'scotland';
  if (value === 'northern ireland' || value === 'ni' || value === 'n ireland') {
    return 'northern ireland';
  }
  return null;
}

function todayDate(ctx: UnitedKingdomContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Intake year of the next cycle: 13 January is the main equal-consideration date. */
function resolveIntakeYear(profile: Profile, ctx: UnitedKingdomContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 0, 13) ? year + 1 : year;
}

// ---------- fees ----------

function capFor(nation: Nation | null): { amount: number; reason: string; citation: RuleCitation } {
  switch (nation) {
    case 'wales':
      return {
        amount: WALES_CAP,
        reason: `Wales caps full-time undergraduate home fees at ${gbp(WALES_CAP)} for 2026/27.`,
        citation: citation('walesFees'),
      };
    case 'scotland':
      return {
        amount: SCOTLAND_RUK_CAP,
        reason: `Scotland caps home fees at ${gbp(SCOTLAND_HOME_RATE)} for students ordinarily resident in Scotland and at the rest-of-UK rate of ${gbp(SCOTLAND_RUK_CAP)} for students resident elsewhere in the UK; the profile does not place you in Scotland, so the rest-of-UK cap is shown.`,
        citation: citation('scotlandFees'),
      };
    case 'northern ireland':
      return {
        amount: NORTHERN_IRELAND_RUK_CAP,
        reason: `Northern Ireland caps home fees at ${gbp(NORTHERN_IRELAND_HOME_RATE)} for students ordinarily resident in Northern Ireland and at ${gbp(NORTHERN_IRELAND_RUK_CAP)} for students resident elsewhere in the UK; the profile does not place you in Northern Ireland, so the rest-of-UK cap is shown.`,
        citation: citation('northernIrelandFees'),
      };
    case 'england':
      return {
        amount: ENGLAND_CAP,
        reason: `England caps full-time undergraduate home fees at ${gbp(ENGLAND_CAP)} for 2026/27 (rising to ${gbp(10050)} for 2027/28).`,
        citation: citation('englandFees'),
      };
    default:
      return {
        amount: ENGLAND_CAP,
        reason: `Home fees in England are capped at ${gbp(ENGLAND_CAP)} for 2026/27. Wales uses the same cap; Scotland (${gbp(SCOTLAND_HOME_RATE)} for Scottish-resident students) and Northern Ireland (${gbp(NORTHERN_IRELAND_HOME_RATE)} for NI-resident students) differ — set the region to refine.`,
        citation: citation('englandFees'),
      };
  }
}

interface FeeAnswer {
  feeStatus: RuleVerdict<FeeStatus>;
  defaultFee: RuleVerdict<Money | null>;
}

function homeAnswer(nation: Nation | null, reason: string): FeeAnswer {
  const cap = capFor(nation);
  return {
    feeStatus: { value: 'home', reason, citation: cap.citation },
    defaultFee: {
      value: money(cap.amount, 'year'),
      reason: cap.reason,
      citation: cap.citation,
    },
  };
}

function internationalAnswer(reason: string): FeeAnswer {
  return {
    feeStatus: { value: 'international', reason, citation: citation('englandFees') },
    defaultFee: {
      value: null,
      reason: 'Overseas fees are set by each provider and are not capped; check the course page.',
      citation: citation('englandFees'),
    },
  };
}

function feeVerdicts(profile: Profile, ctx: UnitedKingdomContext): FeeAnswer {
  const nats = nationalities(profile);

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality and residence together decide home fee status: British and Irish citizens are settled automatically, EU/EEA/Swiss nationals need EU Settlement Scheme status, and everyone needs three years’ ordinary residence in the UK.',
        citation: citation('englandFees'),
        needs: ['nationalities', 'residence'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality and residence are known.',
        citation: citation('englandFees'),
        needs: ['nationalities', 'residence'],
      },
    };
  }

  const residence = (profile.residence ?? '').toUpperCase();
  if (!residence) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Home fee status is residence-based: you need three years’ ordinary residence in the UK before the first day of the academic year. Tell us where you live.',
        citation: citation('englandFees'),
        needs: ['residence'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once the country of residence is known.',
        citation: citation('englandFees'),
        needs: ['residence'],
      },
    };
  }

  const british = nats.includes('GB');
  const irish = nats.includes('IE');
  const eea = nats.some((code) => code !== 'IE' && EU_EEA_CH[code] === true);
  const years = profile.residenceYears;
  const nation = nationOf(ctx.region);

  if (residence !== 'GB') {
    // Outside the UK. Only the temporary Brexit offer for UK nationals in the EEA/Switzerland can help.
    if (british && EU_EEA_CH[residence] === true && years === undefined) {
      return {
        feeStatus: {
          value: 'unknown',
          reason:
            'UK nationals living in the EEA or Switzerland keep home fee status for courses starting before 1 January 2028 when they have lived in the EEA, Switzerland or the UK for the last three years; the profile does not record how long you have lived there.',
          citation: citation('englandFees'),
          needs: ['residenceYears'],
        },
        defaultFee: {
          value: null,
          reason: 'Set once the years of residence are known.',
          citation: citation('englandFees'),
          needs: ['residenceYears'],
        },
      };
    }
    if (british && EU_EEA_CH[residence] === true && years !== undefined && years >= 3) {
      const intake = profile.intakeYear ?? resolveIntakeYear(profile, ctx);
      if (intake <= 2027) {
        return homeAnswer(
          nation,
          'UK nationals living in the EEA or Switzerland keep home fee status for courses starting before 1 January 2028 when they have lived in the EEA, Switzerland or the UK for the last three years, were living in the EEA or Switzerland on 31 December 2020, and have lived continuously in the EEA, Switzerland or the UK since. Confirm the 31 December 2020 condition with the university.',
        );
      }
    }
    return internationalAnswer(
      'Fee status follows residence: without three years’ ordinary residence in the UK before the course starts you are charged the overseas rate, whatever your nationality.',
    );
  }

  if (years === undefined) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Three years’ ordinary residence in the UK before the first day of the academic year is required for home status; the profile does not record how long you have lived there.',
        citation: citation('englandFees'),
        needs: ['residenceYears'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once the years of UK residence are known.',
        citation: citation('englandFees'),
        needs: ['residenceYears'],
      },
    };
  }

  if (years < 3) {
    return internationalAnswer(
      `You have lived in the UK for ${years} ${years === 1 ? 'year' : 'years'}; home status needs three years’ ordinary residence before the first day of the academic year, so the overseas rate applies.`,
    );
  }

  if (british || irish) {
    return homeAnswer(
      nation,
      'British citizens — and Irish citizens, who are treated as settled — have home fee status with three years’ ordinary residence in the UK before the course starts.',
    );
  }

  if (eea) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'EU/EEA/Swiss nationals qualify for home status only with settled or pre-settled status under the EU Settlement Scheme, on top of three years’ residence. The profile has no immigration-status field, so confirm your EUSS status with the university or UKCISA before relying on home fees.',
        citation: citation('englandFees'),
      },
      defaultFee: {
        value: null,
        reason: `If settlement is confirmed, the home cap applies (England ${gbp(ENGLAND_CAP)} for 2026/27); otherwise the provider sets the overseas rate.`,
        citation: citation('englandFees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'unknown',
      reason:
        'Home status also needs settled status in the UK (for example indefinite leave to remain) or another listed category such as refugee status. The profile has no immigration-status field, so confirm it with the university; otherwise the overseas rate applies.',
      citation: citation('englandFees'),
    },
    defaultFee: {
      value: null,
      reason: `If settlement is confirmed, the home cap applies (England ${gbp(ENGLAND_CAP)} for 2026/27); otherwise the provider sets the overseas rate.`,
      citation: citation('englandFees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return {
      value: 'unknown',
      reason: 'Add your school-leaving diploma (kind, country, name) to check UK entry.',
      citation: citation('ucasEntry'),
      needs: ['diploma'],
    };
  }

  if (diploma.kind === 'A_LEVELS') {
    return {
      value: 'direct',
      reason:
        'A levels are the standard UK Level 3 entry qualification. Universities and colleges set their own grade and subject requirements for each course, so check the course page.',
      citation: citation('ucasEntry'),
    };
  }

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'The IB Diploma is a UK Level 3 qualification that UCAS courses accept, and its components carry UCAS Tariff points. Providers set the grade requirements per course (often expressed in IB points or Tariff points), so check the course page.',
      citation: citation('ucasEntry'),
    };
  }

  if (diploma.kind === 'US_HSD' || diploma.kind === 'AP') {
    return {
      value: 'unknown',
      reason:
        'A US High School Diploma is not a UK Level 3 qualification on its own: providers decide whether it meets entry, often asking for AP exams or SAT scores alongside it. A UK ENIC statement of comparability shows how it compares, but admission stays the provider’s decision.',
      citation: citation('ucasEntry'),
    };
  }

  if (diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'unknown',
      reason:
        'The European Baccalaureate is widely accepted, but UK providers set their own equivalence and grade requirements; check the course page and, if asked, a UK ENIC statement.',
      citation: citation('ucasEntry'),
    };
  }

  return {
    value: 'unknown',
    reason: `UK providers decide how a foreign diploma (${diploma.country || 'country unknown'}) meets their entry requirements, and many accept equivalents to UK qualifications. A UK ENIC statement of comparability compares it to the UK framework, but the provider decides.`,
    citation: citation('enic', 'UK ENIC Statement of Comparability'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: UnitedKingdomContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-autumn`,
      label: 'UCAS: Oxford, Cambridge, medicine, dentistry and veterinary (equal consideration)',
      date: `${year - 1}-10-15`,
    },
    {
      intake: `${year}-autumn`,
      label: 'UCAS: equal consideration date for most undergraduate courses',
      date: `${year}-01-13`,
    },
    {
      intake: `${year}-autumn`,
      label: 'UCAS: final date for applications (later applications go to Clearing)',
      date: `${year}-06-30`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'UCAS Undergraduate',
      url: SOURCES.ucas.url,
      deadlines,
    },
  ];
}

// ---------- visa and language ----------

function visaVerdict(
  profile: Profile,
  ctx: UnitedKingdomContext,
): RuleVerdict<{ required: boolean | null; fundsProof?: Money }> {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      value: { required: null },
      reason:
        'Nationality is needed: British and Irish citizens need no Student visa; everyone else does unless they already hold another UK immigration permission.',
      citation: citation('studentVisa'),
      needs: ['nationalities'],
    };
  }

  if (nats.includes('GB')) {
    return {
      value: { required: false },
      reason: 'British citizens do not need a Student visa to study in the UK.',
      citation: citation('money'),
    };
  }

  if (nats.includes('IE')) {
    return {
      value: { required: false },
      reason:
        'Irish citizens do not need a Student visa: the Common Travel Area lets them live and study in the UK.',
      citation: citation('money'),
    };
  }

  if ((profile.residence ?? '').toUpperCase() === 'GB') {
    return {
      value: { required: null },
      reason:
        'You already live in the UK: with settled status, pre-settled status or another immigration permission you may not need a Student visa at all, and the profile has no immigration-status field. Check your permission with the university’s visa team before applying.',
      citation: citation('studentVisa'),
    };
  }

  const london = ctx.region ? normalizeText(ctx.region).includes('london') : false;
  const monthly = london ? LONDON_MONTHLY : OUTSIDE_LONDON_MONTHLY;
  const where = london ? 'London' : 'outside London';
  return {
    value: { required: true, fundsProof: money(monthly, 'month') },
    reason: `The Student route needs a CAS from the provider, maintenance funds of ${gbp(monthly)} per month for up to 9 months (${where}) held for 28 days, and the Immigration Health Surcharge. If you have been in the UK with a valid visa for at least 12 months you do not have to prove the maintenance funds.`,
    citation: citation('money', 'GOV.UK Student visa: money you need'),
  };
}

function languageFloorVerdict(profile: Profile): RuleVerdict<string | null> {
  const nats = nationalities(profile);
  if (nats.some((code) => ENGLISH_EXEMPT[code] === true)) {
    return {
      value: null,
      reason:
        'Your nationality is on the GOV.UK list of countries whose nationals do not have to prove English for the Student route (which also covers a qualification equivalent to a UK degree taught in one of them). The provider can still set its own English requirement for the course.',
      citation: citation('english'),
    };
  }

  return {
    value: 'CEFR B2',
    reason:
      'The Student route requires CEFR B2 at degree level and above (B1 below degree level), proved by a Secure English Language Test or by the provider’s own assessment, or by a UK school qualification or a degree taught in English (an Ecctis code for non-UK degrees). The provider’s admission requirement is often higher — check the course.',
    citation: citation('english'),
    ...(nats.length ? {} : { needs: ['nationalities' as const] }),
  };
}

// ---------- entry point ----------

/** Deterministic UK country rules. Always answers for GB. */
export function evaluateUnitedKingdom(
  profile: Profile,
  ctx: UnitedKingdomContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'GB',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile, ctx),
    languageFloor: languageFloorVerdict(profile),
  };
}

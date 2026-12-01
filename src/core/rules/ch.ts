/**
 * Switzerland country rules (plan 41, W7). Pure functions over the cantonal
 * tuition fees, the swissuniversities admission list and the residence rules
 * for people without gainful employment. Every value was read on the official
 * page named in SOURCES on 2026-12-01.
 *
 * Switzerland sets no national tuition: the cantonal universities publish their
 * own fee, and several of them charge students who did not live in Switzerland
 * before their studies a higher "foreign" rate. The fee status therefore turns
 * on residence, not nationality.
 */
import type {
  CountryRulesResult,
  FeeStatus,
  Money,
  Profile,
  ProfileField,
  RecognitionClass,
  RuleCitation,
  RuleVerdict,
} from '../contracts';

const EFFECTIVE_YEAR = 2026;

interface Source {
  url: string;
  effectiveYear: number;
  note?: string;
}

type SourceKey = 'fees' | 'admission' | 'funds' | 'residence';

const SOURCES: Record<SourceKey, Source> = {
  // swissuniversities: fees per semester in CHF, domestic and foreign students;
  // "The information provided by the higher education institutions on their
  // respective webpages applies."
  fees: {
    url: 'https://www.swissuniversities.ch/en/themen/lehre-studium/information-on-studies/tuition-fees/tuition-fees-at-universities',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Academic year 2026/27; e.g. Bern 850 domestic / 2,550 foreign, ETH 730 / 2,190, USI 2,000 / 4,000, St. Gallen 1,070 / 3,103',
  },
  // swissuniversities: "The following map/list shows the admission requirements
  // of the Swiss Universities for the academic year 2026/27. The relevant legal
  // provisions of the each university are decisive."
  admission: {
    url: 'https://www.swissuniversities.ch/en/topics/studying/admission-to-universities/countries-1',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // CUAE (the admissions offices of the Swiss universities): "a student must
  // demonstrate that they have a disposable monthly sum that is above the
  // eligibility threshold for social assistance" — cantonal amounts.
  funds: {
    url: 'https://permis.cuae.ch/sufficient-financial-means?lang=en',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // ch.ch (Federal Chancellery): EU/EFTA nationals stay 90 days without a
  // permit and then register as a person without gainful employment; non-EU/EFTA
  // nationals apply for the permit before arrival and may need a visa.
  residence: {
    url: 'https://www.ch.ch/en/foreign-nationals-in-switzerland/entry-and-stay-in-switzerland/living-in-switzerland-without-gainful-employment',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** EU/EFTA nationals, who need no visa and register with the canton instead. */
const EU_EFTA: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

/** Lowest and highest semester fee any cantonal university charges (CHF). */
const FEE_DOMESTIC_LOW = 435;
const FEE_DOMESTIC_HIGH = 2000;
/** Highest "foreign" semester fee in the swissuniversities table (USI). */
const FEE_FOREIGN_HIGH = 4000;

function citation(key: SourceKey, note?: string): RuleCitation {
  const source = SOURCES[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

const chf = (amount: number): string => amount.toLocaleString('en-GB');


function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? [];
  return [
    ...new Set(
      list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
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
          'Nationality is needed to say whether you are treated as a Swiss-domiciled student: Switzerland has no national tuition, and several cantons charge students who move to Switzerland for their studies a higher rate.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality and residence are known.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
    };
  }

  if (nats.includes('CH') || profile.residence === 'CH') {
    return {
      feeStatus: {
        value: 'home',
        reason: `Swiss-domiciled students pay the cantonal fee, CHF ${chf(FEE_DOMESTIC_LOW)}-${chf(FEE_DOMESTIC_HIGH)} per semester at the universities in the swissuniversities table, plus the compulsory fees each institution charges.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason:
          'Each cantonal university sets its own semester fee and publishes it; there is no national amount.',
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `Students who move to Switzerland for their studies pay the fee of the canton they study in: CHF ${chf(FEE_DOMESTIC_LOW)}-${chf(FEE_DOMESTIC_HIGH)} per semester at universities that do not differentiate, and up to CHF ${chf(FEE_FOREIGN_HIGH)} where they do (Bern CHF 2,550, ETH Zurich and EPFL CHF 2,190, St. Gallen CHF 3,103, USI CHF 4,000 at 2026/27 rates). EU/EEA nationality does not lower the fee; residence does.`,
      citation: citation('fees', 'swissuniversities: fees per semester, foreign students'),
    },
    defaultFee: {
      value: null,
      reason:
        'There is no national default: each cantonal university publishes its own fee, and the "foreign" rate differs per canton.',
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
      'Add your school-leaving diploma (kind, country, name) to check Swiss admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'swissuniversities publishes the admission requirements per country and per university for 2026/27, and the legal provisions of each university are decisive; a foreign upper-secondary certificate that is not recognised directly can still admit through a complementary examination (ECUS) or the university’s entrance examination. Check the entry for your diploma country and the university you want.',
    citation: citation('admission'),
  };
}

// ---------- routes ----------

function routes(): CountryRulesResult['routes'] {
  return [
    {
      name: 'University admissions office (no national portal)',
      url: citation('admission').url,
      deadlines: [],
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
        'Nationality is needed: EU/EFTA nationals register with the canton for a stay over 90 days, while other nationals apply for the residence permit before arrival and may also need a visa.',
      citation: citation('residence'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EFTA[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EFTA nationals may stay 90 days in a six-month period without a permit and then register as a person without gainful employment with the cantonal migration authority, showing sufficient financial resources and health and accident insurance; students are issued a permit for the duration of their studies.',
      citation: citation('residence'),
    };
  }

  return {
    value: { required: true },
    reason:
      'Non-EU/EFTA students apply for the residence permit at the cantonal migration authority before arrival and, depending on nationality, also for a visa at the Swiss representation. They must show sufficient financial resources so as not to depend on social assistance, health and accident insurance, a study plan, proof of admission and confirmation that they will leave Switzerland at the end of their studies. The amount of the financial proof is cantonal; there is no national figure.',
    citation: citation('residence'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'Switzerland sets no national language floor: the language of instruction is German, French or Italian depending on the university (and English in some master’s programmes), and each institution publishes the recognised certificates and levels. Check the programme.',
    citation: citation('admission'),
  };
}

// ---------- entry point ----------

/** Deterministic Swiss country rules. Always answers for CH. */
export function evaluateSwitzerland(profile: Profile): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'CH',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

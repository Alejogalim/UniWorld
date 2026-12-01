/**
 * Belgium country rules (plan 41, W7), Flemish Community. Pure functions over
 * the tuition fees, admission requirements and student visa. Every value was
 * read on the official page named in SOURCES on 2026-12-01.
 *
 * Belgium has no federal tuition rule: the Flemish Community sets the fee that
 * its universities and university colleges charge, and the French Community
 * sets its own. These rules cover the Flemish Community (Dutch- and
 * English-taught programmes in Flanders and Brussels).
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

type SourceKey = 'fees' | 'admission' | 'visa';

const SOURCES: Record<SourceKey, Source> = {
  // Study in Flanders: "Tuition fees for a full time degree programme (60 ECTS
  // credits) for academic year 2026-2027: EU/EEA nationals: 1,181.40 euro. For
  // Non-EU/EEA nationals: Full-time programme: 5,300 euro - 12,000 euro".
  fees: {
    url: 'https://www.studyinflanders.be/practical-information/tuition-fees',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Flanders: "Most qualifications obtained abroad do not grant direct
  // admission"; English B2 for English-taught programmes, Dutch B2 for most
  // Dutch-taught bachelor's programmes.
  admission: {
    url: 'https://www.studyinflanders.be/practical-information/admission-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Flanders: EEA and Swiss nationals need no visa; non-EEA students
  // need a student visa (type D); "The minimum amount required for 2026-2027 is
  // €1062,00 per month".
  visa: {
    url: 'https://www.studyinflanders.be/practical-information/visa-requirements',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Standard Flemish tuition for a 60-ECTS year, EU/EEA students, 2026/27. */
const FEE_EU = 1181.4;
/** Fee range institutions charge non-EU/EEA students, 2026/27. */
const FEE_NON_EU_MIN = 5300;
const FEE_NON_EU_MAX = 12000;
/** Proof of solvency per month for a student visa, 2026/27. */
const SOLVENCY_MONTH = 1062;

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

const eur = (amount: number): string => amount.toLocaleString('en-GB');

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'EUR', period };
}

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
          'Nationality is needed: EU/EEA students pay the standard Flemish tuition, while non-EU/EEA students pay the higher fee each institution sets.',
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
        reason: `EU/EEA nationals pay €${eur(FEE_EU)} for a full-time programme of 60 ECTS credits in 2026/27 at Flemish public institutions; recognised refugees can qualify for the scholarship rate, and institutions may deviate for specific programmes.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(FEE_EU, 'year'),
        reason: `The standard Flemish tuition for a 60-ECTS year in 2026/27 is €${eur(FEE_EU)} for EU/EEA nationals.`,
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `Non-EU/EEA students pay €${eur(FEE_NON_EU_MIN)}-${eur(FEE_NON_EU_MAX)} per year at Flemish public institutions (schools of arts €8,800-25,000); the institution sets the amount per programme, and recognised refugees may be exempt from the higher fee.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason: 'Each institution sets the non-EU/EEA fee per programme and publishes it.',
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
      'Add your school-leaving diploma (kind, country, name) to check Flemish admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'Most qualifications obtained abroad do not grant direct admission: the diploma is not automatically treated as equivalent to a Flemish one, and the institution decides after an individual application. Ask the admission office of the institution you apply to.',
    citation: citation('admission'),
  };
}

// ---------- routes ----------

function routes(): CountryRulesResult['routes'] {
  return [
    {
      name: 'Flemish higher education institution (no national portal)',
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
        'Nationality is needed: EEA and Swiss nationals need no visa; most other students need a student visa (type D) before coming to Belgium.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EEA nationals (EU, Norway, Iceland and Liechtenstein) and Swiss nationals do not need a visa to enter Belgium; register with the municipality after arrival.',
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true, fundsProof: money(SOLVENCY_MONTH, 'month') },
    reason: `Non-EEA students need a student visa (type D) applied for at the Belgian embassy or consulate before arrival. Proof of solvency for 2026-27 is €${eur(SOLVENCY_MONTH)} per month, shown as a blocked account or bank guarantee of twelve times that amount (€${eur(SOLVENCY_MONTH * 12)}).`,
    citation: citation('visa', 'Study in Flanders: proof of solvency 2026-27'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'English B2 for programmes taught in English (TOEFL 72-94 internet-based or IELTS 6.0 overall); Dutch B2 for most Dutch-taught bachelor’s programmes, C1 for some.',
    reason:
      'The Flemish institutions apply these levels; the exact certificate and score can differ per programme, and medicine, dentistry and veterinary science also require a Dutch language entry examination.',
    citation: citation('admission'),
  };
}

// ---------- entry point ----------

/** Deterministic Belgian (Flemish Community) country rules. Always answers for BE. */
export function evaluateBelgium(profile: Profile): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'BE',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

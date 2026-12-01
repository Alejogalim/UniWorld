/**
 * Poland country rules (plan 41, W7). Pure functions over the tuition-fee
 * exemptions, the institutional admission and the national visa. Every value
 * was read on the official page named in SOURCES on 2026-12-01.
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
  // study.gov.pl (NAWA): full-time studies in Polish at public institutions are
  // tuition-free for Polish citizens and for foreign students meeting the
  // statutory exemption, which includes EU/EEA and Swiss citizens; programmes
  // in a foreign language may charge fees.
  fees: {
    url: 'https://study.gov.pl/tuition-fees',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // study.gov.pl: "Admission is organised directly by individual higher
  // education institutions. Requirements, deadlines and required documents …";
  // "certain foreign applicants may be required to provide proof of knowledge
  // of the language of instruction at a minimum B2 level".
  admission: {
    url: 'https://study.gov.pl/how-to-apply',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // study.gov.pl: EU citizens need only a valid travel document; non-EU citizens
  // need a visa (type D); temporary residence permit stamp duty PLN 340.
  visa: {
    url: 'https://study.gov.pl/visa-application',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Stamp duty for a temporary residence permit for study purposes (PLN). */
const RESIDENCE_DUTY = 340;
/** Residence card fee (PLN), reduced rate for eligible students. */
const CARD_FEE = 100;
const CARD_FEE_REDUCED = 50;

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

const pln = (amount: number): string => amount.toLocaleString('en-GB');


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
          'Nationality is needed: full-time studies in Polish at public institutions are free for Polish citizens and for the foreign students who meet the statutory exemption, which includes EU/EEA and Swiss citizens.',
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

  if (nats.includes('PL') || nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      feeStatus: {
        value: 'eu',
        reason:
          'Full-time studies conducted in Polish at public higher education institutions are tuition-free for EU/EEA and Swiss citizens (and their family members residing in Poland), holders of permanent residence or EU long-term resident status, refugees and holders of a Pole’s Card. Programmes taught in a foreign language may charge tuition, including at public institutions.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason:
          'There is no national amount: it is €0 only for full-time Polish-taught studies at a public institution, and each institution sets the fee for its foreign-language programmes.',
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason:
        'Students outside the statutory exemption pay the tuition the institution sets, which varies by institution and programme; doctoral schools are tuition-free, but programmes in a foreign language may charge fees.',
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'Poland sets no national fee: "Do not rely on general national estimates when planning your budget" — each institution publishes its own.',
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
      'Add your school-leaving diploma (kind, country, name) to check Polish admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'Admission is organised directly by each higher education institution, which checks the foreign certificate and the programme-specific documents (translations, entrance examination or aptitude test, portfolio). Ask the admission office of the institution you apply to.',
    citation: citation('admission'),
  };
}

// ---------- routes ----------

function routes(): CountryRulesResult['routes'] {
  return [
    {
      name: 'Higher education institution admission (no national portal)',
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
        'Nationality is needed: EU citizens enter with a travel document only; most non-EU citizens need a visa.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss citizens need no visa: "the only thing you need to have to enter Poland is a valid travel document or a document confirming identity and citizenship". Register your residence with the Voivodeship Office for stays over three months.',
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true },
    reason: `Non-EU citizens need a Schengen visa for stays up to 90 days or a Polish national visa (type D) for study, plus a temporary residence permit for longer stays (stamp duty PLN ${pln(RESIDENCE_DUTY)}, residence card PLN ${pln(CARD_FEE)} or ${pln(CARD_FEE_REDUCED)} at the reduced rate). The consulate requires "sufficient means to support yourself"; Poland publishes no fixed monthly amount.`,
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'Proof of the language of instruction at the level the programme sets; for some foreign applicants the institution requires at least B2.',
    reason:
      'Poland sets no national test score: "certain foreign applicants may be required to provide proof of knowledge of the language of instruction at a minimum B2 level" and each institution fixes the accepted certificate.',
    citation: citation('admission'),
  };
}

// ---------- entry point ----------

/** Deterministic Polish country rules. Always answers for PL. */
export function evaluatePoland(profile: Profile): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'PL',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

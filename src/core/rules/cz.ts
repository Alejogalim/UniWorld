/**
 * Czechia country rules (plan 41, W7). Pure functions over the tuition-free
 * study in Czech, the residence routes and the language level. Every value was
 * read on the official page named in SOURCES on 2026-12-01.
 *
 * Czechia sets no fee by nationality: the language of the programme decides.
 * Czech-taught degrees at public and state institutions are free for everyone;
 * English-taught programmes charge what the institution sets.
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

type SourceKey = 'fees' | 'finances' | 'visa' | 'admission';

const SOURCES: Record<SourceKey, Source> = {
  // Study in Czechia: "If you are admitted to a Czech-taught programme at a
  // public university, you do not pay tuition fees"; "Public and state higher
  // education institutions in Czechia offer tuition-free degree programmes
  // taught in Czech, regardless of nationality"; Czech-taught degrees require
  // "at least B2 level Czech".
  fees: {
    url: 'https://studyin.gov.cz/plan-your-studies/learn-czech-study-tuition-free',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Czechia: "study in English or another foreign language: usually
  // 0-6,000 EUR per year"; "medicine, arts and some specialised fields: usually
  // 8,000-25,000 EUR per year"; private universities set their own fees.
  finances: {
    url: 'https://studyin.gov.cz/plan-your-studies/scholarships-and-finances',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Czechia: "If yes [EU, EEA or Switzerland], you do not need a visa to
  // study in Czechia"; register your residence with the Foreign Police within 30
  // working days for stays over 30 days; non-EU "may need a visa or residence
  // permit".
  visa: {
    url: 'https://studyin.gov.cz/get-ready-for-czechia/visas-and-permits',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Study in Czechia: "Each university sets its own admission requirements,
  // deadlines and application process"; "Each university and faculty is
  // responsible for its own admission procedure"; "Many applications for
  // programmes starting in September close between February and April".
  admission: {
    url: 'https://studyin.gov.cz/plan-your-studies/how-to-apply',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Typical annual fee range for English-taught programmes (EUR). */
const ENGLISH_FEE_MIN = 0;
const ENGLISH_FEE_MAX = 6000;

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
          'Tuition in Czechia depends on the language of the programme, not on nationality: Czech-taught degrees at public institutions are free for everyone, English-taught ones are charged. Tell us your nationality so the residence and admission side can be answered too.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once the programme’s language of instruction is known.',
        citation: citation('fees'),
        needs: ['nationalities'],
      },
    };
  }

  return {
    feeStatus: {
      value: 'exempt',
      reason: `Public and state institutions charge no tuition for degree programmes taught in Czech, regardless of nationality; English-taught programmes usually cost €${eur(ENGLISH_FEE_MIN)}-${eur(ENGLISH_FEE_MAX)} per year (medicine and arts €8,000-25,000), and private universities set their own fees.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason: `There is no national amount: it is €0 for a Czech-taught programme at a public or state institution, otherwise the fee is set by the institution (English-taught programmes are usually €${eur(ENGLISH_FEE_MIN)}-${eur(ENGLISH_FEE_MAX)} per year).`,
      citation: citation('finances'),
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
      'Add your school-leaving diploma (kind, country, name) to check Czech admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'Each university and faculty is responsible for its own admission procedure: it sets the requirements, the entrance exam or interview and the documents, which can include the recognition of your foreign certificate. Deadlines vary by programme — many September intakes close between February and April — so follow the deadline of the programme you apply to.',
    citation: citation('admission'),
  };
}

// ---------- routes ----------

function routes(): CountryRulesResult['routes'] {
  return [
    {
      name: 'University or faculty admission (no national portal)',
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
        'Nationality is needed: EU/EEA and Swiss citizens need no visa; students from outside the EU may need a visa or residence permit.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss citizens do not need a visa to study in Czechia and enter with a passport or national ID card; for a stay over 30 days register your residence with the Foreign Police within 30 working days of arrival (the dormitory usually registers you).',
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true },
    reason:
      'Students from outside the EU may need a visa or a residence permit; the route depends on the length and type of stay (short-term visa up to 90 days, long-term visa or long-term residence permit for study). Czechia publishes the required documents and funds at the embassy responsible for your country.',
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'Czech at B2 for Czech-taught degree programmes (the university checks it at admission); English-taught programmes set their own English requirement.',
    reason:
      'Study in Czechia states that Czech-taught degree programmes require at least B2 level Czech and that the university checks whether your Czech is good enough when you apply.',
    citation: citation('fees'),
  };
}

// ---------- entry point ----------

/** Deterministic Czech country rules. Always answers for CZ. */
export function evaluateCzechia(profile: Profile): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'CZ',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

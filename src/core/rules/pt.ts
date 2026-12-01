/**
 * Portugal country rules (plan 41, W7). Pure functions over the access routes
 * of the Instituto para o Ensino Superior (IES) and the national study visa.
 * Every value was read on the official page named in SOURCES on 2026-12-01.
 *
 * Portugal publishes no national tuition for degree programmes: the public
 * institutions set the "propina" they charge, and international students are
 * admitted through a separate contest that each institution opens. The rules
 * therefore leave the amount unpublished instead of quoting an old figure.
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

type SourceKey = 'access' | 'international' | 'visa';

const SOURCES: Record<SourceKey, Source> = {
  // IES (Instituto para o Ensino Superior): "A candidatura ao ensino superior
  // público é feita anualmente através de um concurso nacional organizado pelo
  // Instituto para o Ensino Superior (IES, I.P.)"; "A candidatura é apresentada
  // diretamente junto da instituição de ensino superior responsável pelo curso.
  // Os requisitos, prazos, vagas e procedimentos de candidatura devem ser
  // consultados junto da respetiva instituição."
  access: {
    url: 'https://iesuperior.pt/acesso/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // IES: the international-student statute (Decreto-Lei n.º 36/2014, altered and
  // republished by Decreto-Lei n.º 62/2018) and the special contest that each
  // institution opens; "As instituições de ensino superior podem fixar vagas".
  international: {
    url: 'https://iesuperior.pt/estudante-internacional/',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // Portuguese Ministry of Foreign Affairs: "Third-country nationals are
  // required to hold a long stay visa to enter and stay in Portugal for over 90
  // days. The following citizens are exempt from that obligation: European Union
  // Member State citizen; State party to the European Economic Area Agreement …";
  // higher education students must be accepted and "have enough financial
  // resources to attend such program".
  visa: {
    url: 'https://vistos.mne.gov.pt/en/national-visas/general-information/who-needs-a-visa',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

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
          'Nationality is needed: Portuguese and EU/EEA students apply through the national contest as national or equivalent students, while other students use the international-student contest each institution opens.',
        citation: citation('access'),
        needs: ['nationalities'],
      },
      defaultFee: {
        value: null,
        reason: 'Set once nationality is known.',
        citation: citation('access'),
        needs: ['nationalities'],
      },
    };
  }

  const national = nats.includes('PT') || nats.some((code) => EU_EEA_CH[code] === true);
  return {
    feeStatus: {
      value: national ? 'eu' : 'international',
      reason: national
        ? 'Portuguese and EU/EEA students apply through the national access contest (concurso nacional de acesso) for public institutions; the institution sets the tuition it charges each year (propina) and any enrolment fee, and Portugal publishes no national amount here.'
        : 'Students outside the EU/EEA apply through the international-student contest (concurso especial de estudante internacional, Decreto-Lei n.º 36/2014 as republished by Decreto-Lei n.º 62/2018); each institution sets its vacancies, selection criteria and tuition, so Portugal publishes no national amount.',
      citation: citation(national ? 'access' : 'international'),
    },
    defaultFee: {
      value: null,
      reason:
        'The institution fixes the annual tuition (propina) it charges; there is no national default to quote.',
      citation: citation(national ? 'access' : 'international'),
    },
  };
}

// ---------- recognition ----------

function unknownRecognition(reason: string, needs: ProfileField[]): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('international'), needs };
}

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Portuguese admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'Each institution sets the requirements, deadlines and selection criteria of its own contest, including the entry exams and the minimum grades it requires; the Portuguese diploma or a legally equivalent foreign qualification is what admission is checked against. Ask the institution you apply to.',
    citation: citation('access'),
  };
}

// ---------- routes ----------

function routes(profile: Profile): CountryRulesResult['routes'] {
  const nats = nationalities(profile);
  const national = nats.includes('PT') || nats.some((code) => EU_EEA_CH[code] === true);
  return [
    {
      name: national ? 'Concurso Nacional de Acesso (IES)' : 'International-student contest (institution)',
      url: citation(national ? 'access' : 'international').url,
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
        'Nationality is needed: EU/EEA and Swiss citizens are exempt from the long-stay visa; other nationals need one for a stay over 90 days.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'European Union Member State citizens and citizens of states party to the EEA Agreement (plus third countries with an EU freedom-of-movement agreement) are exempt from the long-stay visa.',
      citation: citation('visa', 'MFA: who needs a visa'),
    };
  }

  return {
    value: { required: true },
    reason:
      'Third-country nationals need a long-stay visa for a stay over 90 days; for higher education the consulate requires admission to a recognised institution and enough financial resources to attend the programme. The consulate of your country publishes the exact documents.',
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'Portugal sets no national language floor: Portuguese-taught programmes ask for a Portuguese certificate (for example CAPLE) at the level the institution fixes, and English-taught programmes set their own English requirement. Check the programme.',
    citation: citation('international'),
  };
}

// ---------- entry point ----------

/** Deterministic Portuguese country rules. Always answers for PT. */
export function evaluatePortugal(profile: Profile): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'PT',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

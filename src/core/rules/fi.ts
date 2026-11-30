/**
 * Finland country rules (W2.D). Deterministic verdicts over a hand-curated,
 * versioned policy block in data/rules/fi.json — no network at runtime.
 * Sources: Studyinfo / Finnish National Agency for Education, Study in Finland
 * and the Finnish Immigration Service, checked 2026-11-30.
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
import raw from '../../../data/rules/fi.json';

export interface FinlandContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

interface FiSource {
  url: string;
  effectiveYear: number;
  note?: string;
}

interface FiRulesFile {
  v: number;
  country: string;
  effectiveYear: number;
  retrievedAt: string;
  sources: Record<string, FiSource>;
  curated: {
    applicationFee: number;
    tuitionMin: number;
    tuitionMax: number;
    maintenanceMonth: number;
    maintenanceYear: number;
    deadlines: {
      english: { opens: string; close: string };
      finnishSwedish: { opens: string; close: string };
      autumn: { opens: string; close: string };
    };
  };
}

const data = raw as unknown as FiRulesFile;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

function citation(key: keyof FiRulesFile['sources'], note?: string): RuleCitation {
  const source = data.sources[key];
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
      list
        .map((code) => code.trim().toUpperCase())
        .filter((code) => /^[A-Z]{2}$/.test(code)),
    ),
  ];
}

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'EUR', period };
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "01-15" -> "15 January". */
function humanDate(monthDay: string): string {
  const [month, day] = monthDay.split('-').map(Number);
  return `${day} ${MONTHS[(month ?? 1) - 1]}`;
}

function unknownRecognition(
  reason: string,
  needs: ProfileField[],
): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('recognition'), needs };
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
          'Nationality is needed to decide tuition: Finnish, EU/EEA and Swiss citizens pay none for degree studies.',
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

  const home = nats.includes('FI');
  const eu = nats.some((code) => EU_EEA_CH[code] === true);

  if (home || eu) {
    return {
      feeStatus: {
        value: home ? 'home' : 'eu',
        reason: `${home ? 'Finnish' : 'EU/EEA and Swiss'} citizens pay no tuition or application fee for bachelor’s and master’s degree studies.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'year'),
        reason: 'No tuition for Finnish, EU/EEA and Swiss citizens.',
        citation: citation('fees'),
      },
    };
  }

  const { tuitionMin, tuitionMax, applicationFee } = data.curated;
  return {
    feeStatus: {
      value: 'international',
      reason: `Non-EU/EEA/Swiss students pay tuition for English-taught bachelor’s and master’s programmes, typically €${tuitionMin.toLocaleString('en-US')}–€${tuitionMax.toLocaleString('en-US')} per year set by the institution, plus a €${applicationFee} application fee (charged for all degree programmes whatever the language). Degree programmes taught in Finnish or Swedish and doctoral programmes are free, and exemptions apply to permanent residents and holders of a continuous permit granted for reasons other than studies.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'Each higher education institution sets its own tuition per programme and publishes it on Studyinfo; Finland has no national amount.',
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Finnish eligibility.',
      ['diploma'],
    );
  }

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'An International Baccalaureate (IB) diploma is on Studyinfo’s list of qualifications that make you eligible to apply for bachelor’s studies in Finland; each programme still applies its own admission criteria and language requirement.',
      citation: citation('eligibility', 'Studyinfo: who can apply for bachelor’s level studies'),
    };
  }

  if (diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'direct',
      reason:
        'A European Baccalaureate (EB) diploma is on Studyinfo’s list of qualifications that make you eligible to apply for bachelor’s studies in Finland; programme-specific criteria still apply.',
      citation: citation('eligibility', 'Studyinfo: who can apply for bachelor’s level studies'),
    };
  }

  if (diploma.kind === 'NATIONAL' && (diploma.country ?? '').toUpperCase() === 'FI') {
    return {
      value: 'direct',
      reason:
        'The Finnish matriculation examination is on Studyinfo’s eligibility list for bachelor’s studies; programme-specific criteria still apply.',
      citation: citation('eligibility'),
    };
  }

  return unknownRecognition(
    'Finnish higher education institutions decide whether a foreign qualification makes you eligible; there is no national admission database. Studyinfo’s general rule is that you are usually eligible if you are eligible for higher education in the awarding country, and the Finnish National Agency for Education (FNAE) can issue a recognition decision on the qualification.',
    [],
  );
}

// ---------- routes and deadlines ----------

function todayDate(ctx: FinlandContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** The English-taught January window is the main one; after 1 February the next intake is a year later. */
function resolveIntakeYear(profile: Profile, ctx: FinlandContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const cutoff = new Date(Date.UTC(year, 1, 1));
  return current.getTime() <= cutoff.getTime() ? year : year + 1;
}

function routes(profile: Profile, ctx: FinlandContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const { english, finnishSwedish, autumn } = data.curated.deadlines;
  const deadlines: RouteDeadline[] = [];
  const add = (intake: string, label: string, date: string) => {
    if (profile.intakeYear || date >= todayIso) {
      deadlines.push({ intake, label, date });
    }
  };

  add(
    `${year}-autumn`,
    `Joint application, English-taught programmes (${humanDate(english.opens)} to ${humanDate(english.close)})`,
    `${year}-${english.close}`,
  );
  add(
    `${year}-autumn`,
    `Joint application, Finnish/Swedish-taught programmes (${humanDate(finnishSwedish.opens)} to ${humanDate(finnishSwedish.close)})`,
    `${year}-${finnishSwedish.close}`,
  );
  add(
    `${year + 1}-spring`,
    `Autumn joint application (${humanDate(autumn.opens)} to ${humanDate(autumn.close)}) for programmes starting in January ${year + 1}`,
    `${year}-${autumn.close}`,
  );

  return [
    {
      name: 'Studyinfo joint application (up to six choices)',
      url: citation('deadlines').url,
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
        'Nationality is needed: EU/EEA/Swiss citizens register their right of residence, everyone else needs a student residence permit.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  const exempt = nats.some((code) => EU_EEA_CH[code] === true);
  if (exempt) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss citizens need no residence permit for studies; register your right of residence with the Finnish Immigration Service if you stay over three months.',
      citation: citation('visa'),
    };
  }

  const { maintenanceMonth, maintenanceYear } = data.curated;
  return {
    value: {
      required: true,
      fundsProof: money(maintenanceMonth, 'month'),
    },
    reason: `Non-EU/EEA students need a student residence permit and must prove €${maintenanceMonth}/month — €${maintenanceYear.toLocaleString('en-US')} in the bank for studies of a year or longer — plus the tuition fee if it is not yet paid, and insurance.`,
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'Finland sets no national language floor: each programme sets its own English requirement (usually IELTS or TOEFL), while Finnish- and Swedish-taught programmes require Finnish or Swedish (YKI or the institution’s own test). Check the programme’s admission criteria.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

export function evaluateFinland(
  profile: Profile,
  ctx: FinlandContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'FI',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

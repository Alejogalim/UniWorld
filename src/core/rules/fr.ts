/**
 * France country rules (W2.D). Deterministic verdicts over a hand-curated,
 * versioned policy block in data/rules/fr.json — no network at runtime.
 * Sources: Campus France, the Ministry of Higher Education, Parcoursup,
 * ENIC-NARIC France and France-Visas, checked 2026-11-30.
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
import raw from '../../../data/rules/fr.json';

export interface FranceContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
  /** `private` blanks the national fee: private HEIs publish their own tuition. */
  institution?: 'public' | 'private';
  /** Region of residence; "Quebec"/"Québec" marks the Quebec-resident fee exemption. */
  region?: string;
  /** Explicit Quebec-residence flag when the UI knows it. */
  quebecResident?: boolean;
}

interface FrSource {
  url: string;
  effectiveYear: number;
  note?: string;
}

interface FrRulesFile {
  v: number;
  country: string;
  effectiveYear: number;
  retrievedAt: string;
  sources: Record<string, FrSource>;
  curated: {
    fees: {
      bachelorEu: number;
      bachelorNonEu: number;
      masterEu: number;
      masterNonEu: number;
      engineeringEu: number;
      doctoralEu: number;
      doctoralNonEu: number;
      privateMin: number;
      privateMax: number;
    };
    visa: {
      fundsMonth: number;
      fundsMonthPrevious: number;
      visaFeeEef: number;
      visaFeeOther: number;
    };
    taxHouseholdYears: number;
    deadlines: {
      parcoursup: {
        catalogue: string;
        wishes: string;
        wishesClose: string;
        confirm: string;
        admissionEnd: string;
      };
      dap: {
        opens: string;
        close: string;
        universityReply: string;
        studentReply: string;
      };
    };
  };
}

const data = raw as unknown as FrRulesFile;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

function citation(key: keyof FrRulesFile['sources'], note?: string): RuleCitation {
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

function isQuebecResident(_profile: Profile, ctx: FranceContext): boolean {
  if (ctx.quebecResident === true) return true;
  if (ctx.region && /qu[eé]bec/i.test(ctx.region)) return true;
  return false;
}

/** Declared France as tax residence or attached to a French tax household for more than two years. */
function isFrenchTaxHousehold(profile: Profile): boolean {
  return (
    (profile.residence ?? '').toUpperCase() === 'FR' &&
    (profile.residenceYears ?? 0) > data.curated.taxHouseholdYears
  );
}

function feeVerdicts(
  profile: Profile,
  ctx: FranceContext,
): { feeStatus: RuleVerdict<FeeStatus>; defaultFee: RuleVerdict<Money | null> } {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed to decide between the EU/EEA/Swiss rate and the differentiated non-EU rate.',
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

  const home = nats.includes('FR');
  const eu = nats.some((code) => EU_EEA_CH[code] === true);
  const { fees, taxHouseholdYears } = data.curated;
  const privateHei = ctx.institution === 'private';

  if (privateHei) {
    const status: FeeStatus = home ? 'home' : eu ? 'eu' : 'international';
    return {
      feeStatus: {
        value: status,
        reason: `Your national fee status would be "${status}", but the national rate does not set the price at a private institution: private HEIs publish their own tuition, typically €${fees.privateMin.toLocaleString('en-US')}–€${fees.privateMax.toLocaleString('en-US')} a year.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason: 'Private HEIs publish their own tuition per programme.',
        citation: citation('fees'),
      },
    };
  }

  if (home) {
    return {
      feeStatus: {
        value: 'home',
        reason: `French nationals pay the national rate: €${fees.bachelorEu} per year for a bachelor’s degree (licence) in 2026-27.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(fees.bachelorEu, 'year'),
        reason: `The 2026-27 national bachelor’s rate is €${fees.bachelorEu} per year.`,
        citation: citation('fees'),
      },
    };
  }

  if (eu) {
    return {
      feeStatus: {
        value: 'eu',
        reason: `EU/EEA/Swiss nationals pay the national rate: €${fees.bachelorEu} per year for a bachelor’s degree (licence) in 2026-27. The differentiated non-EU rate does not apply.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(fees.bachelorEu, 'year'),
        reason: `The 2026-27 national bachelor’s rate is €${fees.bachelorEu} per year for EU/EEA/Swiss nationals.`,
        citation: citation('fees'),
      },
    };
  }

  if (isQuebecResident(profile, ctx) || isFrenchTaxHousehold(profile)) {
    const basis = isQuebecResident(profile, ctx)
      ? 'Quebec residents are exempt from the differentiated rate by right'
      : `a student attached to a French tax household for more than ${taxHouseholdYears} years is exempt from the differentiated rate by right`;
    return {
      feeStatus: {
        value: 'exempt',
        reason: `${basis}, so you pay the national rate: €${fees.bachelorEu} per year for a bachelor’s degree in 2026-27.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(fees.bachelorEu, 'year'),
        reason: `Exempt from the €${fees.bachelorNonEu} differentiated rate; the national bachelor’s rate is €${fees.bachelorEu} per year.`,
        citation: citation('fees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `Non-EU/EEA/Swiss students pay the differentiated rate: €${fees.bachelorNonEu} per year for a bachelor’s degree in 2026-27. Exemptions by right apply to Quebec residents, long-term residents, students attached to a French tax household for more than two years, refugees and subsidiary-protection holders (and their children), and some CPGE students; institutions may also grant discretionary waivers on request.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: money(fees.bachelorNonEu, 'year'),
      reason: `The 2026-27 differentiated bachelor’s rate is €${fees.bachelorNonEu} per year; a waiver is possible at the institution’s discretion.`,
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check French access.',
      ['diploma'],
    );
  }

  if (diploma.kind === 'NATIONAL' && (diploma.country ?? '').toUpperCase() === 'FR') {
    return {
      value: 'direct',
      reason:
        'The French baccalauréat gives access to first-year licence studies; apply on Parcoursup, which selects for most programmes. Non-EU nationals holding the French bac apply through Parcoursup and the Études en France procedure in parallel.',
      citation: citation('dap', 'Ministry: candidates holding the French bac use Parcoursup'),
    };
  }

  if (diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'direct',
      reason:
        'The European Baccalaureate is treated like the French baccalauréat: apply on Parcoursup. Non-EU nationals living in an Études en France country follow the Études en France procedure in parallel.',
      citation: citation('dap', 'Ministry: French or European baccalaureate holders use Parcoursup'),
    };
  }

  return unknownRecognition(
    'France has no automatic equivalence for a foreign secondary diploma such as the IB: the university decides admission. Non-EU/EEA/Swiss applicants living abroad use the DAP (Études en France, or the dossier blanc at the embassy); EU/EEA/Swiss applicants use Parcoursup. ENIC-NARIC France can issue an attestation de comparabilité, but it is advisory and does not bind the university.',
    [],
  );
}

// ---------- routes and deadlines ----------

function todayDate(ctx: FranceContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Parcoursup wishes close on 11 March; after the confirmation date the next intake is a year later. */
function resolveIntakeYear(profile: Profile, ctx: FranceContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const cutoff = new Date(Date.UTC(year, 3, 1));
  return current.getTime() <= cutoff.getTime() ? year : year + 1;
}

function routes(profile: Profile, ctx: FranceContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const { parcoursup, dap } = data.curated.deadlines;
  const intake = `${year}-autumn`;

  const add = (
    into: RouteDeadline[],
    label: string,
    date: string,
  ) => {
    if (profile.intakeYear || date >= todayIso) {
      into.push({ intake, label, date });
    }
  };

  const parcoursupDeadlines: RouteDeadline[] = [];
  add(
    parcoursupDeadlines,
    `Parcoursup: register and submit your wishes (${humanDate(parcoursup.wishes)} to ${humanDate(parcoursup.wishesClose)})`,
    `${year}-${parcoursup.wishesClose}`,
  );
  add(
    parcoursupDeadlines,
    `Parcoursup: confirm every wish (deadline ${humanDate(parcoursup.confirm)}); main admission runs to ${humanDate(parcoursup.admissionEnd)}`,
    `${year}-${parcoursup.confirm}`,
  );

  const dapDeadlines: RouteDeadline[] = [];
  add(
    dapDeadlines,
    `DAP dossier (non-EU first-year applicants): submit by ${humanDate(dap.close)}`,
    `${year - 1}-${dap.close}`,
  );
  add(
    dapDeadlines,
    `DAP: universities answer by ${humanDate(dap.universityReply)}`,
    `${year}-${dap.universityReply}`,
  );
  add(
    dapDeadlines,
    `DAP: accept or decline your offer by ${humanDate(dap.studentReply)}`,
    `${year}-${dap.studentReply}`,
  );

  return [
    {
      name: 'Parcoursup (EU/EEA/Swiss, European-bac and French-bac applicants)',
      url: citation('deadlines').url,
      deadlines: parcoursupDeadlines,
    },
    {
      name: 'DAP – Études en France (non-EU/EEA/Swiss first-year applicants)',
      url: citation('dap').url,
      deadlines: dapDeadlines,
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
        'Nationality is needed: EU/EEA/Swiss citizens need no visa, everyone else needs a VLS-TS étudiant.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  const exempt = nats.some((code) => EU_EEA_CH[code] === true);
  if (exempt) {
    return {
      value: { required: false },
      reason:
        'EU/EEA/Swiss citizens need no visa or residence permit to study in France; they enrol like French students.',
      citation: citation('visa'),
    };
  }

  const { fundsMonth, fundsMonthPrevious, visaFeeEef, visaFeeOther } = data.curated.visa;
  return {
    value: {
      required: true,
      fundsProof: money(fundsMonth, 'month'),
    },
    reason: `Non-EU/EEA/Swiss students need a long-stay VLS-TS étudiant, applied for through the Études en France/Campus France procedure where it applies, with proof of resources of €${fundsMonth}/month from 1 August 2026 (it was €${fundsMonthPrevious}/month before) and health insurance. The visa fee is €${visaFeeEef} in Études en France countries and €${visaFeeOther} elsewhere.`,
    citation: citation('funds', 'French Embassy: €877.50/month from 1 August 2026'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'France sets no national English floor: English-taught programmes set their own test. French-taught programmes normally require B2 (DELF/DALF/TCF), and non-EU first-year applicants through the DAP must normally sit a paid French language test unless exempt. Check the programme.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

export function evaluateFrance(
  profile: Profile,
  ctx: FranceContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'FR',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

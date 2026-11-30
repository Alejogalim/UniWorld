/**
 * Sweden country rules (W2.D). Deterministic verdicts over a hand-curated,
 * versioned policy block in data/rules/se.json — no network at runtime.
 * Sources: University Admissions in Sweden (UHR), the Swedish Migration
 * Agency and UHR's ENIC-NARIC pages, checked 2026-11-30.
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
import raw from '../../../data/rules/se.json';

export interface SwedenContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

interface SeSource {
  url: string;
  effectiveYear: number;
  note?: string;
}

interface SeRulesFile {
  v: number;
  country: string;
  effectiveYear: number;
  retrievedAt: string;
  sources: Record<string, SeSource>;
  curated: {
    applicationFee: number;
    maintenanceMonth: number;
    deadlines: {
      firstRound: { opens: string; application: string; fee: string };
      secondRound: { opens: string; application: string; fee: string };
    };
    english: {
      ielts: number;
      ieltsSection: number;
      toefl: number;
      toeflWriting: number;
      toeflNew: number;
      toeflNewSection: number;
      pte: number;
      pteWriting: number;
      cambridge: number;
    };
  };
}

const data = raw as unknown as SeRulesFile;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

function citation(key: keyof SeRulesFile['sources'], note?: string): RuleCitation {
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
  return { amount, currency: 'SEK', period };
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
          'Nationality is needed to decide whether you pay tuition: Swedish, EU/EEA and Swiss citizens are exempt.',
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

  const home = nats.includes('SE');
  const eu = nats.some((code) => EU_EEA_CH[code] === true);

  if (home) {
    return {
      feeStatus: {
        value: 'home',
        reason: 'Swedish citizens pay no application or tuition fees at first- and second-cycle level.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'year'),
        reason: 'No tuition for Swedish citizens.',
        citation: citation('fees'),
      },
    };
  }

  if (eu) {
    return {
      feeStatus: {
        value: 'eu',
        reason:
          'EU/EEA and Swiss citizens pay no application or tuition fees; document your citizenship to University Admissions by the fee-exemption deadline.',
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'year'),
        reason: 'No tuition or application fee for EU/EEA/Swiss citizens.',
        citation: citation('fees'),
      },
    };
  }

  const fee = data.curated.applicationFee;
  return {
    feeStatus: {
      value: 'international',
      reason: `Non-EU/EEA/Swiss students pay tuition set by each university and a SEK ${fee} application fee per semester (one payment per semester). Exemptions exist for Swedish permanent residence permits, long-term resident status and temporary permits granted for reasons other than studies.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'Each university sets its own tuition per programme and publishes it in the course/programme listing; Sweden has no national amount.',
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check Swedish eligibility.',
      ['diploma'],
    );
  }

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'An IB Diploma that lists its subjects meets the general entry requirements for bachelor’s studies in Sweden (a non-regular IB Diploma is also accepted). Programme-specific requirements and the English 6 requirement still apply, and applicants awarded the diploma in May 2027 should use the second admissions round.',
      citation: citation('ib', 'University Admissions: IB studies'),
    };
  }

  if (diploma.kind === 'NATIONAL' && (diploma.country ?? '').toUpperCase() === 'SE') {
    return {
      value: 'direct',
      reason:
        'A Swedish upper-secondary qualification (gymnasieexamen) meets the general entry requirements; the programme’s specific entry requirements still apply.',
      citation: citation('entry'),
    };
  }

  return unknownRecognition(
    'Swedish higher education institutions decide admission on the foreign diploma, and there is no national admission database. UHR (ENIC-NARIC Sweden) publishes what your qualification corresponds to and whether it gives basic eligibility; ask the programme how it assesses your diploma.',
    [],
  );
}

// ---------- routes and deadlines ----------

function todayDate(ctx: SwedenContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** First-round deadline is 15 January in the intake year; after it the next intake is a year later. */
function resolveIntakeYear(profile: Profile, ctx: SwedenContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const cutoff = new Date(Date.UTC(year, 0, 15));
  return current.getTime() <= cutoff.getTime() ? year : year + 1;
}

function routes(profile: Profile, ctx: SwedenContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const { firstRound, secondRound } = data.curated.deadlines;
  const intake = `${year}-autumn`;
  const deadlines: RouteDeadline[] = [];
  const add = (label: string, date: string) => {
    if (profile.intakeYear || date >= todayIso) {
      deadlines.push({ intake, label, date });
    }
  };

  add(
    `First round (international applicants): apply by ${humanDate(firstRound.application)}, fee and documents by ${humanDate(firstRound.fee)}`,
    `${year}-${firstRound.application}`,
  );
  add(
    `First round: application-fee and fee-exemption documents due ${humanDate(firstRound.fee)}`,
    `${year}-${firstRound.fee}`,
  );
  add(
    `Second round (regular Swedish round; many English-taught programmes closed): apply by ${humanDate(secondRound.application)}`,
    `${year}-${secondRound.application}`,
  );
  add(
    `Second round: application-fee and documents due ${humanDate(secondRound.fee)}`,
    `${year}-${secondRound.fee}`,
  );

  return [
    {
      name: 'universityadmissions.se',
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
        'Nationality is needed: EU/EEA citizens need no residence permit, Swiss citizens need one for stays over three months, and everyone else needs a residence permit for studies.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  const swiss = nats.includes('CH');
  const euEea = nats.some((code) => code !== 'CH' && EU_EEA_CH[code] === true);
  if (euEea) {
    return {
      value: { required: false },
      reason:
        'EU/EEA citizens have the right of residence and need no residence permit for studies; if you stay for a year or more, register with the Swedish Tax Agency.',
      citation: citation('visa'),
    };
  }

  const maintenance = money(data.curated.maintenanceMonth, 'month');
  if (swiss) {
    return {
      value: { required: true, fundsProof: maintenance },
      reason: `Swiss citizens need no entry visa but must apply for a residence permit to stay longer than three months, showing SEK ${maintenance.amount.toLocaleString('en-US')}/month for 2026 applications.`,
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true, fundsProof: maintenance },
    reason: `Non-EU/EEA students need a residence permit; the university must confirm your tuition is paid before the permit is granted, and you must show SEK ${maintenance.amount.toLocaleString('en-US')}/month (applications in 2026; SEK 10,584/month applied to 2025 applications) plus a comprehensive health-insurance policy for stays under a year.`,
    citation: citation('visa'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  const e = data.curated.english;
  return {
    value:
      `English 6 (English Level 2) for English-taught bachelor's programmes: ` +
      `IELTS Academic ${e.ielts} overall with no section below ${e.ieltsSection}; ` +
      `TOEFL iBT ${e.toefl} with a written section of ${e.toeflWriting} (results up to 20 Jan 2026) or ${e.toeflNew} on the 1–6 scale with no section below ${e.toeflNewSection} (from 21 Jan 2026); ` +
      `PTE Academic ${e.pte} with writing ${e.pteWriting}; ` +
      `Cambridge C1 Advanced ${e.cambridge}. ` +
      'Exempt if your upper-secondary studies are from a listed country or you hold 60 ECTS taught in English in the EU/EEA, Switzerland or a listed English-speaking country.',
    reason:
      'Sweden sets a national English requirement (English 6/English Level 2) for English-taught bachelor’s courses and programmes; Swedish-taught programmes require Swedish (Svenska 3 or TISUS).',
    citation: citation('english', 'University Admissions: English language requirements'),
  };
}

// ---------- entry point ----------

export function evaluateSweden(
  profile: Profile,
  ctx: SwedenContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'SE',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

/**
 * Italy country rules (W2.D). Deterministic verdicts over a hand-curated,
 * versioned policy block in data/rules/it.json — no network at runtime.
 *
 * Fees are ISEE-based and set by each university, so `defaultFee` stays null
 * with the reason; recognition follows Annex 1 of the MUR circolare, which is
 * written as criteria rather than a country list. Sources: the MUR circolare
 * valid for 2026/27 and 2027/28 with its Annexes 1 and 2, Universitaly, and
 * the Bari fee rules, checked 2026-11-30.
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
import raw from '../../../data/rules/it.json';

export interface ItalyContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
  /** `private` blanks the fee: private institutions publish their own contribution. */
  institution?: 'public' | 'private';
}

interface ItSource {
  url: string;
  effectiveYear: number;
  note?: string;
}

interface ItRulesFile {
  v: number;
  country: string;
  effectiveYear: number;
  retrievedAt: string;
  sources: Record<string, ItSource>;
  curated: {
    visaFundsYear: number;
    languageLevel: string;
    recognition: {
      schoolYears: number;
      shortSystemYears: Record<string, number>;
      ibPoints: number;
      ibSubjects: number;
      ibHlPoints: number;
      usAps: number;
      usApMin: number;
    };
    visaDeadlines: Record<string, string>;
  };
}

const data = raw as unknown as ItRulesFile;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

function citation(key: keyof ItRulesFile['sources'], note?: string): RuleCitation {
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

function euros(value: number): string {
  return `€${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "11-30" -> "30 November". */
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

function feeVerdicts(
  profile: Profile,
  ctx: ItalyContext,
): { feeStatus: RuleVerdict<FeeStatus>; defaultFee: RuleVerdict<Money | null> } {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed to place you: EU students are treated like Italians and file an ISEE, while non-EU students with family income abroad normally file an ISEE parificato.',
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

  const home = nats.includes('IT');
  const eu = nats.some((code) => EU_EEA_CH[code] === true);
  const status: FeeStatus = home ? 'home' : eu ? 'eu' : 'international';

  if (ctx.institution === 'private') {
    return {
      feeStatus: {
        value: status,
        reason: `Your public fee status would be "${status}", but private institutions set their own contribution and Italy publishes no national amount.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason: 'Private institutions publish their own contribution per programme.',
        citation: citation('fees'),
      },
    };
  }

  if (status === 'international') {
    return {
      feeStatus: {
        value: 'international',
        reason:
          'Italy has no national tuition: each university sets ISEE-based contribution bands, a no-tax area and a maximum. A non-EU student whose family lives and earns abroad files an ISEE parificato (a CAF recomputes the ISEE on foreign income) to be placed in a lower band; without it the university normally places you in the maximum band — at Bari, ISEE parificato requests after 30 September 2026 are put in the maximum contribution band. Students from the countries listed in DM 464/2019 with certified hardship pay a fixed €200 contribution, and refugees or subsidiary-protection holders are exempt.',
        citation: citation('fees', 'ISEE parificato and the maximum band'),
      },
      defaultFee: {
        value: null,
        reason:
          'The contribution depends on your ISEE parificato and on the university’s own bands: the maximum annual contribution, the no-tax area and the bands are published in each university’s fee regulation, and there is no national amount.',
        citation: citation('feesNational', 'national framework: no-tax area and per-university ISEE bands'),
      },
    };
  }

  return {
    feeStatus: {
      value: status,
      reason: `${home ? 'Italian' : 'EU/EEA/Swiss'} students are treated alike (DPCM 30.4.1997): you file an ordinary ISEE for the right to higher education at a CAF or on the INPS site and the university places you in an ISEE band, with a no-tax area below the threshold it publishes. Each university sets its own bands and maximum; Italy has no national tuition amount.`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: null,
      reason:
        'The contribution follows your ISEE and the university’s bands, published in its fee regulation; there is no national amount.',
      citation: citation('feesNational'),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check access under Annex 1 of the Italian procedures.',
      ['diploma'],
    );
  }

  const rules = data.curated.recognition;
  const country = (diploma.country ?? '').toUpperCase();

  if (diploma.kind === 'IB') {
    const ib = profile.grades?.ib;
    const subjects = ib?.subjects ?? [];
    const total =
      ib?.predictedTotal ?? (subjects.length ? subjects.reduce((sum, item) => sum + item.score, 0) : undefined);
    const hl = subjects.filter((item) => item.level === 'HL');
    const hlPoints = hl.reduce((sum, item) => sum + item.score, 0);
    const rule = `Annex 1 point 6 accepts the IB Diploma with at least ${rules.ibPoints} points in ${rules.ibSubjects} subjects, ${rules.ibHlPoints} of them at Higher Level, with TOK, CAS and the Extended Essay passed, from an IBO-recognised school, and only if you were promoted to the penultimate class of your home system before starting the IB; the institution also asks for the ARDI correspondence statement and a CIMEA verification.`;

    if (total === undefined) {
      return unknownRecognition(
        `${rule} Add your predicted or final IB total and your six subjects with levels to check it.`,
        ['grades'],
      );
    }
    if (total < rules.ibPoints) {
      return unknownRecognition(
        `Your IB total of ${total} is below the ${rules.ibPoints}-point minimum in ${rule} The institution decides whether anything else qualifies you.`,
        [],
      );
    }
    if (subjects.length < rules.ibSubjects) {
      return unknownRecognition(
        `Your IB total meets the ${rules.ibPoints}-point minimum, but the Italian rule also needs ${rules.ibSubjects} subjects with ${rules.ibHlPoints} points at Higher Level. ${rule} Add your subject list and levels.`,
        ['grades'],
      );
    }
    if (hlPoints < rules.ibHlPoints) {
      return unknownRecognition(
        `Your Higher Level subjects add up to ${hlPoints} points, below the ${rules.ibHlPoints} the Italian rule needs (three HL subjects at an average of 4). ${rule}`,
        [],
      );
    }
    return {
      value: 'direct',
      reason: `Your IB result meets the Annex 1 conditions: at least ${rules.ibPoints} points, ${rules.ibHlPoints} of them at Higher Level. ${rule}`,
      citation: citation('annex1', 'point 6: International Baccalaureate'),
    };
  }

  if (diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'direct',
      reason:
        'The European Baccalaureate from a European School or an accredited European School gives access to Italian higher education (Annex 1 point 7); these schools are also on the list exempt from the Italian language test in Annex 2.',
      citation: citation('annex1', 'point 7: European Schools'),
    };
  }

  if (diploma.kind === 'A_LEVELS') {
    return {
      value: 'direct',
      reason:
        'Three GCE/IGCE A-levels in subjects relevant to the course, at passing grade, give access (Annex 1 point 5); three Advanced Highers, or two Advanced Highers plus four Highers, work for Scottish qualifications. The institution checks subject relevance, and foreign citizens on Italian-taught courses must include an A-level in Italian.',
      citation: citation('annex1', 'point 5: United Kingdom qualifications'),
    };
  }

  if (diploma.kind === 'US_HSD' || diploma.kind === 'AP') {
    const aps = profile.grades?.ap?.exams ?? [];
    const passed = new Set(
      aps.filter((exam) => exam.score >= rules.usApMin).map((exam) => exam.name.trim().toLowerCase()),
    );
    if (passed.size >= rules.usAps) {
      return {
        value: 'direct',
        reason: `A US High School Diploma plus at least ${rules.usAps} Advanced Placements scored ${rules.usApMin}–5 in different subjects relevant to the course gives access (Annex 1 point 4); foreign citizens on Italian-taught courses must include an AP in Italian. The institution verifies the subjects.`,
        citation: citation('annex1', 'point 4: US High School Diploma'),
      };
    }
    if ((profile.universityYearsCompleted ?? 0) >= 1) {
      return {
        value: 'direct',
        reason:
          'A US High School Diploma followed by one complete year of university studies gives access (Annex 1 point 4); that year cannot be counted again for course shortening. The institution verifies the transcript.',
        citation: citation('annex1', 'point 4: High School Diploma plus one academic year'),
      };
    }
    return {
      value: 'one_year_study',
      reason: `A US High School Diploma alone does not give access (Annex 1 point 4): you need either ${rules.usAps} Advanced Placements scored ${rules.usApMin}–5 in different subjects relevant to the course, or one complete year of university studies. Add your AP exams or the years of university you have completed.`,
      citation: citation('annex1', 'point 4: US High School Diploma'),
      needs: ['grades', 'universityYearsCompleted'],
    };
  }

  if (diploma.kind === 'NATIONAL' && country === 'IT') {
    return {
      value: 'direct',
      reason:
        'An Italian upper-secondary diploma (diploma di superamento dell’esame di Stato) gives access to first-cycle courses; access-programmed courses still require their admission test.',
      citation: citation('annex2'),
    };
  }

  if (diploma.kind === 'NATIONAL' && EU_EEA_CH[country] === true) {
    return {
      value: 'direct',
      reason: `A ${country} secondary qualification that gives access to university at home is accepted under Annex 1 point 1, which applies the Lisbon Convention: the qualification must come after at least ${rules.schoolYears} years of schooling and show no substantial difference with the Italian diploma. The institution makes the decision (Law 148/2002); a CIMEA comparability statement from the ARDI database or a Dichiarazione di valore can support it.`,
      citation: citation('annex1', 'point 1: titles after at least 12 years of schooling'),
    };
  }

  return unknownRecognition(
    `Italy requires at least ${rules.schoolYears} years of schooling before university (Annex 1 point 1), and shorter systems must add one year of university for an 11-year system or two for a 10-year system, or a recognised post-secondary or foundation year (point 2.1). We do not hold the length of your ${country || 'foreign'} diploma: tell us how many university years you have completed and ask the institution, which alone evaluates the qualification (Law 148/2002). A CIMEA comparability statement or the ARDI database can support the evaluation, and a foreign university degree needs a CIMEA statement or a Dichiarazione di valore for a master’s.`,
    ['universityYearsCompleted'],
  );
}

// ---------- routes and deadlines ----------

function todayDate(ctx: ItalyContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** The visa deadline falls in the calendar year the academic year starts; after it the next intake applies. */
function resolveIntakeYear(profile: Profile, ctx: ItalyContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const deadline = data.curated.visaDeadlines[String(year)];
  if (!deadline) return year + 1;
  const cutoff = new Date(`${year}-${deadline}T23:59:59Z`);
  return current.getTime() <= cutoff.getTime() ? year : year + 1;
}

function routes(profile: Profile, ctx: ItalyContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const intake = `${year}-autumn`;
  const visa = data.curated.visaDeadlines[String(year)];
  const deadlines: RouteDeadline[] = [];

  if (visa) {
    const date = `${year}-${visa}`;
    if (profile.intakeYear || date >= todayIso) {
      deadlines.push({
        intake,
        label: `Study visa: apply at the Italian consulate by ${humanDate(visa)} ${year}, on a pre-enrolment validated by the university (each university may set an earlier course deadline)`,
        date,
      });
    }
  }

  return [
    {
      name: 'Universitaly pre-enrolment + study visa (non-EU applicants residing abroad)',
      url: citation('circolare').url,
      deadlines,
    },
    {
      name: 'Direct application to the institution (EU/EEA/Swiss, Italian and already-resident applicants)',
      url: citation('circolare').url,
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
        'Nationality is needed: EU/EEA/Swiss citizens need no visa or permit, everyone else needs a type D study visa and a residence permit.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA/Swiss citizens are outside the visa and residence-permit procedures: they enrol directly at the institution, which still evaluates the foreign qualification. Stays over three months are registered at the registry office.',
      citation: citation('visa'),
    };
  }

  const funds = data.curated.visaFundsYear;
  return {
    value: { required: true, fundsProof: money(funds, 'year') },
    reason: `Non-EU students residing abroad need a type D study visa for university enrolment, 365 days with multiple entries, requested at the consulate only after the university validates your Universitaly pre-enrolment, with proof of ${euros(funds)} a year from lawful and traceable sources, suitable accommodation and health insurance. The residence permit is requested within eight working days of arrival, and the visa is revoked if you have not enrolled by 31 January.`,
    citation: citation('circolare', `Circolare 2026/27: funds of ${euros(funds)} per year`),
  };
}

function languageFloorVerdict(profile: Profile): RuleVerdict<string | null> {
  const diploma = profile.diploma;
  const country = (diploma?.country ?? '').toUpperCase();
  const exempt =
    diploma?.kind === 'EUROPEAN_BAC' ||
    (diploma?.kind === 'NATIONAL' && (country === 'IT' || country === 'SM'));

  if (exempt) {
    return {
      value: null,
      reason:
        'You are exempt from the Italian language test: the European Baccalaureate from a European School or an accredited European School, and an Italian (or San Marino) secondary diploma, are on the exemption list of the MUR circolare 2026/27 (section 6 and its Annex 2). The institution may still check the language a course is taught in.',
      citation: citation('language', 'section 6 and Annex 2: exemptions from the Italian language test'),
    };
  }

  return {
    value: 'B2 Italian',
    reason:
      'Institutions test Italian at B2 before the visa request for every Laurea, Laurea magistrale and single-cycle course, and upload the result to your pre-enrolment (MUR circolare 2026/27, section 6); a foundation course requires B1. You are exempt with an Italian secondary diploma from an Italian school abroad, the qualifications in Annex 2 (European Schools, the listed British, French, Spanish, Swiss and German schools in Italy, the International School of Trieste and the IB schools on the ministerial list), San Marino diplomas, Argentine complementary certificates, the Italian language and culture diplomas of the Universities for Foreigners of Perugia and Siena, and CLIQ C1/C2 certificates. Courses taught in English or another language instead require adequate knowledge of the language of instruction.',
    citation: citation('language', 'section 6: Italian B2 at enrolment and its exemptions'),
  };
}

// ---------- entry point ----------

export function evaluateItaly(
  profile: Profile,
  ctx: ItalyContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'IT',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(profile),
  };
}

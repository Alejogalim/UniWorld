/**
 * Austria country rules (plan 41, W7). Pure functions over the statutory
 * Studienbeitrag, the general admission periods and the student residence
 * permit. Every value was read on the official page named in SOURCES on
 * 2026-12-01 and stored with the year it applies to (2026 = academic year
 * 2026/27, plus the 2026 residence amounts).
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

export interface AustriaContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

const EFFECTIVE_YEAR = 2026;

interface Source {
  url: string;
  effectiveYear: number;
  note?: string;
}

type SourceKey = 'fees' | 'oeh' | 'admission' | 'visa';

const SOURCES: Record<SourceKey, Source> = {
  // oesterreich.gv.at: "Studienbeitrag von 363,36 Euro für jedes Semester" once
  // the minimum duration is exceeded by more than two semesters; "Von anderen
  // ordentlichen Studierenden aus Drittstaaten … 726,72 Euro pro Semester".
  fees: {
    url: 'https://www.oesterreich.gv.at/de/themen/bildung_und_ausbildung/hochschulen/universitaet/Seite.160104',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'BMFWF via oesterreich.gv.at, last updated 14.10.2026',
  },
  // OeAD (studyinaustria.at): "Alle Studierenden müssen den ÖH-Beitrag inklusive
  // Unfallversicherungsbeitrag in Höhe von 26,20 Euro pro Semester bezahlen."
  oeh: {
    url: 'https://studyinaustria.at/de/studium-planen/studiengebuehr',
    effectiveYear: EFFECTIVE_YEAR,
  },
  // oesterreich.gv.at: "allgemeine Zulassungsfrist bis spätestens 5. September
  // oder 5. Februar jeden Jahres"; German required for German-taught degrees.
  admission: {
    url: 'https://www.oesterreich.gv.at/de/themen/bildung_und_ausbildung/hochschulen/universitaet/Seite.160102',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'BMFWF via oesterreich.gv.at, last updated 14.10.2026',
  },
  // OeAD: "Aufenthaltsbewilligung – Student"; funds "Studierende bis zum 24.
  // Lebensjahr: EUR 722,58/Monat", "ab dem 24. Lebensjahr: EUR 1.308,39/Monat",
  // permit fee EUR 218.
  visa: {
    url: 'https://oead.at/de/nach-oesterreich/einreise-und-aufenthalt/aufenthaltsbewilligung-student-kein-mobilitaetsprogramm',
    effectiveYear: EFFECTIVE_YEAR,
  },
};

/** Studienbeitrag once the minimum duration plus two tolerance semesters is exceeded. */
const TUITION_EU_OVER = 363.36;
/** Studienbeitrag for non-EU students holding a §64 NAG student residence permit. */
const TUITION_NON_EU = 726.72;
/** ÖH membership fee incl. accident insurance, paid every semester by everyone. */
const OEH_FEE = 26.2;
/** Residence proof of funds per month, 2026: students under 24 (from 24: €1,308.39). */
const FUNDS_UNDER_24 = 722.58;
const FUNDS_FROM_24 = 1308.39;
/** One-off application fee for the student residence permit. */
const PERMIT_FEE = 218;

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

function todayDate(ctx: AustriaContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Winter semester starts in September, so after 5 September the next cycle is meant. */
function resolveIntakeYear(profile: Profile, ctx: AustriaContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const now = todayDate(ctx);
  const year = now.getUTCFullYear();
  return now.getTime() > Date.UTC(year, 8, 5) ? year + 1 : year;
}

// ---------- fees ----------

function feeVerdicts(profile: Profile): {
  feeStatus: RuleVerdict<FeeStatus>;
  defaultFee: RuleVerdict<Money | null>;
} {
  const nats = nationalities(profile);
  const oehNote = ` Everyone also pays the ÖH fee of €${eur(OEH_FEE)} per semester.`;

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed: Austrian, EU/EEA and Swiss students pay the Studienbeitrag only after the minimum duration plus two tolerance semesters, while other third-country students pay it from the first semester.',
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

  if (nats.includes('AT')) {
    return {
      feeStatus: {
        value: 'home',
        reason: `Austrian students pay no Studienbeitrag within the minimum duration plus two tolerance semesters; after that it is €${eur(TUITION_EU_OVER)} per semester.${oehNote}`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'semester'),
        reason: `No Studienbeitrag within the minimum duration; the ÖH fee is €${eur(OEH_FEE)} per semester.`,
        citation: citation('oeh'),
      },
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      feeStatus: {
        value: 'eu',
        reason: `EU/EEA and Swiss nationals have the same fee status as Austrians: no Studienbeitrag within the minimum duration plus two tolerance semesters, then €${eur(TUITION_EU_OVER)} per semester. You are also admitted within the same deadlines as Austrians.${oehNote}`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(0, 'semester'),
        reason: `Tuition is €0 per semester for EU/EEA/Swiss students in the standard study period; the ÖH fee of €${eur(OEH_FEE)} per semester still applies.`,
        citation: citation('oeh'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `Third-country students with a student residence permit pay a Studienbeitrag of €${eur(TUITION_NON_EU)} per semester from the first semester (the lower €${eur(TUITION_EU_OVER)} rate applies to third-country students with another residence title, and only after the tolerance semesters).${oehNote}`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: money(TUITION_NON_EU, 'semester'),
      reason: `€${eur(TUITION_NON_EU)} per semester for third-country students holding a §64 NAG student residence permit.`,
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
      'Add your school-leaving diploma (kind, country, name) to check Austrian admission.',
      ['diploma'],
    );
  }

  return {
    value: 'unknown',
    reason:
      'Austrian universities decide whether a foreign school-leaving certificate is equivalent to an Austrian Reifeprüfungszeugnis; the BMFWF and the university answer recognition questions, and there is no national database to cite. For third-country applicants the university also checks that the diploma admits to university study in the issuing country. Ask the admission office of the university you apply to.',
    citation: citation('admission'),
  };
}

// ---------- routes and deadlines ----------

function routes(profile: Profile, ctx: AustriaContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const today = todayDate(ctx).toISOString().slice(0, 10);
  const deadlines: RouteDeadline[] = [
    {
      intake: `${year}-winter`,
      label: 'General admission period for the winter semester (university admission office)',
      date: `${year}-09-05`,
    },
    {
      intake: `${year}-summer`,
      label: 'General admission period for the summer semester (university admission office)',
      date: `${year + 1}-02-05`,
    },
  ].filter((deadline) => profile.intakeYear !== undefined || deadline.date >= today);

  return [
    {
      name: 'University admission office (no national portal)',
      url: citation('admission').url,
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
        'Nationality is needed: EU/EEA and Swiss nationals need no visa or student residence permit; everyone else needs the "Aufenthaltsbewilligung – Student".',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA and Swiss nationals need no visa and no student residence permit; register your residence (Meldezettel) and, for stays over three months, apply for the registration certificate (Anmeldebescheinigung).',
      citation: citation('visa'),
    };
  }

  return {
    value: { required: true, fundsProof: money(FUNDS_UNDER_24, 'month') },
    reason: `Third-country students need the "Aufenthaltsbewilligung – Student", applied for before entry at the Austrian embassy (one-off fee €${eur(PERMIT_FEE)}). Proof of funds for 2026 is €${eur(FUNDS_UNDER_24)} per month for students under 24 and €${eur(FUNDS_FROM_24)} from 24, for twelve months; accommodation costs above €386.43 per month and health insurance are proved on top of that.`,
    citation: citation('visa', 'OeAD: funds for the student residence permit'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value:
      'German at the level the university requires for a German-taught degree; if you cannot prove it, you sit a supplementary German exam (Ergänzungsprüfung) through a university course that itself requires at least A2 to enrol.',
    reason:
      'Austria sets no single national CEFR level: the university decides, and a candidate without proof of German takes the supplementary exam before admission. English-taught programmes set their own English requirement.',
    citation: citation('admission'),
  };
}

// ---------- entry point ----------

/** Deterministic Austrian country rules. Always answers for AT. */
export function evaluateAustria(profile: Profile, ctx: AustriaContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile);
  return {
    country: 'AT',
    effectiveYear: EFFECTIVE_YEAR,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

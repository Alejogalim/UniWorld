/**
 * Spain country rules (W2.D). Deterministic verdicts over a hand-curated,
 * versioned policy block in data/rules/es.json — no network at runtime.
 *
 * Spain sets no national tuition: each autonomous community fixes the price
 * per credit its public universities charge, so the fee needs the university's
 * community (`ctx.region`). Recognition runs through UNEDasiss, the accreditation
 * service of the UNED. Sources: MICIU price statistics, the Comunitat Valenciana
 * fee decree, UNEDasiss, the Complutense language rule and the Ministry of
 * Inclusion study-stay rules, checked 2026-11-30.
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
import raw from '../../../data/rules/es.json';

export interface SpainContext {
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
  /** `private` blanks the public price: private universities publish their own tuition. */
  institution?: 'public' | 'private';
  /** Autonomous community by name or ISO 3166-2 code ("ES-VC", "Comunitat Valenciana", "Valencia"). */
  region?: string;
}

interface EsSource {
  url: string;
  effectiveYear: number;
  note?: string;
}

interface EsCommunity {
  code: string;
  name: string;
  /** First-enrolment public price per credit, lowest and highest experimental group. */
  credit: [number, number];
  aliases: string[];
}

interface EsRulesFile {
  v: number;
  country: string;
  effectiveYear: number;
  retrievedAt: string;
  sources: Record<string, EsSource>;
  communities: EsCommunity[];
  curated: {
    creditsPerYear: number;
    ipremMonth: number;
    visaMaintenancePercent: number;
    nonEuMultiplier: Record<string, number>;
    spanishSpeakingCountries: string[];
    recognitionGroups: { accreditationOnly: string[] };
    deadlines: {
      accreditationOpen: string;
      accreditationClose: string;
      publishedCycle: number;
      admission: string;
      documents: string;
      pceRegistration: string;
      pceSeptemberRegistration: string;
    };
  };
}

const data = raw as unknown as EsRulesFile;

const EU_EEA_CH: Record<string, true> = {
  AT: true, BE: true, BG: true, HR: true, CY: true, CZ: true, DE: true, DK: true, EE: true,
  FI: true, FR: true, GR: true, HU: true, IE: true, IT: true, LV: true, LT: true,
  LU: true, MT: true, NL: true, PL: true, PT: true, RO: true, SK: true, SI: true,
  ES: true, SE: true, IS: true, LI: true, NO: true, CH: true,
};

const ACCREDITATION_ONLY = new Set(data.curated.recognitionGroups.accreditationOnly);
const SPANISH_SPEAKING = new Set(data.curated.spanishSpeakingCountries);

function citation(key: keyof EsRulesFile['sources'], note?: string): RuleCitation {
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

/** Lowercase, no accents, single spaces — "Comunitat Valenciana" -> "comunitat valenciana". */
function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function euros(value: number): string {
  return `€${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "07-07" -> "7 July". */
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

/** The community a region string names, when we can match it. */
function findCommunity(region: string | undefined): EsCommunity | undefined {
  if (!region) return undefined;
  const wanted = normalizeText(region).replace(/^es /, '');
  if (!wanted) return undefined;
  return data.communities.find((community) => {
    const candidates = [community.code, community.code.replace(/^ES-/, ''), community.name, ...community.aliases];
    return candidates.some((candidate) => {
      const normalized = normalizeText(candidate);
      return normalized === wanted || (normalized.length >= 4 && wanted.includes(normalized));
    });
  });
}

function feeVerdicts(
  profile: Profile,
  ctx: SpainContext,
): { feeStatus: RuleVerdict<FeeStatus>; defaultFee: RuleVerdict<Money | null> } {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason:
          'Nationality is needed: EU/EEA/Swiss and Spanish students pay the community’s public price, and some communities charge non-EU residents differently.',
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

  const home = nats.includes('ES');
  const eu = nats.some((code) => EU_EEA_CH[code] === true);
  const status: FeeStatus = home ? 'home' : eu ? 'eu' : 'international';
  const credits = data.curated.creditsPerYear;

  if (ctx.institution === 'private') {
    return {
      feeStatus: {
        value: status,
        reason: `Your public fee status would be "${status}", but private universities set their own tuition and Spain publishes no default for them.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason: 'Private universities publish their own tuition per programme.',
        citation: citation('fees'),
      },
    };
  }

  const community = findCommunity(ctx.region);
  if (!community) {
    const lows = data.communities.map((item) => item.credit[0]);
    const highs = data.communities.map((item) => item.credit[1]);
    const low = Math.min(...lows);
    const high = Math.max(...highs);
    return {
      feeStatus: {
        value: status,
        reason: `Spain has no national tuition: each autonomous community fixes the price per credit that its public universities charge. In 2025-26 the first-enrolment Grado price runs from ${euros(low)} to ${euros(high)} per credit across the 17 communities (about ${euros(round2(low * credits))}–${euros(round2(high * credits))} for a 60-credit year). Pass the university’s community to get its price.`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: null,
        reason: `The community decides the price per credit (${euros(low)}–${euros(high)} in 2025-26); no national amount exists.`,
        citation: citation('fees'),
      },
    };
  }

  const [min, max] = community.credit;
  const multiplier = status === 'international' ? data.curated.nonEuMultiplier[community.code] ?? 1 : 1;
  const low = round2(min * multiplier);
  const high = round2(max * multiplier);
  const range =
    min === max
      ? `${euros(low)} per credit`
      : `${euros(low)}–${euros(high)} per credit`;

  let statusReason: string;
  if (multiplier > 1) {
    statusReason = `Non-EU students who are not resident in Spain pay double the public price in the ${community.name} (Decreto 101/2024, art. 6), so ${range} at first enrolment in 2025-26, about ${euros(round2(low * credits))}–${euros(round2(high * credits))} for 60 credits. A student residence permit does not count as residence (art. 6.3), so the surcharge usually still applies while you study.`;
  } else if (status === 'international') {
    statusReason = `Non-EU students pay the ${community.name} public price per credit like EU students: ${range} at first enrolment in 2025-26, about ${euros(round2(low * credits))}–${euros(round2(high * credits))} for 60 credits. We hold no verified non-EU surcharge for this community — check its annual fee decree, as several communities do charge one.`;
  } else if (home) {
    statusReason = `Spanish nationals pay the ${community.name} public price: ${range} at first enrolment in 2025-26, about ${euros(round2(low * credits))}–${euros(round2(high * credits))} for 60 credits.`;
  } else {
    statusReason = `EU/EEA/Swiss nationals pay the ${community.name} public price like Spanish students: ${range} at first enrolment in 2025-26, about ${euros(round2(low * credits))}–${euros(round2(high * credits))} for 60 credits.`;
  }

  return {
    feeStatus: {
      value: status,
      reason: statusReason,
      citation:
        multiplier > 1
          ? citation('feesDecree', 'Comunitat Valenciana: non-resident foreign students pay double (art. 6)')
          : citation('fees', `${community.name}, first-enrolment price per credit, course 2025-26`),
    },
    defaultFee: {
      value: money(low, 'credit'),
      reason:
        multiplier > 1
          ? `The cheapest experimental group pays ${euros(low)} per credit and the most expensive ${euros(high)}; the double non-EU price of Decreto 101/2024 art. 6 is already applied. Second and later enrolments cost more.`
          : min === max
            ? `The compiled table shows a single first-enrolment price of ${euros(low)} per credit in the ${community.name} for 2025-26, with no cheaper or dearer experimental group. Second and later enrolments cost more.`
            : `First-enrolment price per credit in the ${community.name} in 2025-26: ${euros(low)} in the cheapest experimental group, ${euros(high)} in the most expensive; the degree's group decides. Second and later enrolments cost more.`,
      citation:
        multiplier > 1
          ? citation('feesDecree', 'price doubled under art. 6; Annex I rates from the community fee decree')
          : citation('fees', `${community.name}, course 2025-26`),
    },
  };
}

// ---------- recognition ----------

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check how you enter a Spanish university.',
      ['diploma'],
    );
  }

  const country = (diploma.country ?? '').toUpperCase();

  if (diploma.kind === 'IB') {
    return {
      value: 'direct',
      reason:
        'The International Baccalaureate sits in the UNEDasiss group that accesses Spanish universities without homologación: request the accreditation with the Calificación de Acceso from your IB results. PCE exams are optional and raise the grade (at least two weighted subjects is the usual advice); the university may also ask you to prove the Bachillerato modality and a language level, and some universities do not accept UNEDasiss at all — check the admission criteria of the one you want.',
      citation: citation('recognition', 'UNEDasiss: IB is in the accreditation group, not the homologación group'),
    };
  }

  if (diploma.kind === 'EUROPEAN_BAC') {
    return {
      value: 'direct',
      reason:
        'The European Baccalaureate sits in the UNEDasiss group that accesses Spanish universities without homologación: request the accreditation with the Calificación de Acceso. PCE exams are optional and improve the admission grade; each university’s admission criteria (modality, language) still apply.',
      citation: citation('recognition', 'UNEDasiss: European Schools are in the accreditation group'),
    };
  }

  if (diploma.kind === 'A_LEVELS') {
    return {
      value: 'direct',
      reason:
        'UK GCE/IGCE A-levels sit in the UNEDasiss group that accesses Spanish universities without homologación (the United Kingdom is in the reciprocity group): request the accreditation with the Calificación de Acceso once you hold the A-levels that give access to university at home. PCE exams raise the admission grade — at least two weighted subjects is the usual advice for the systems in this group; each university’s admission criteria still apply, and a few universities do not use UNEDasiss.',
      citation: citation('recognition', 'UNEDasiss: the United Kingdom accesses through the accreditation'),
    };
  }

  if (diploma.kind === 'NATIONAL' && country === 'ES') {
    return {
      value: 'direct',
      reason:
        'A Spanish Bachillerato gives access once you pass the PAU (EBAU); university pre-enrolment (preinscripción) then allocates places by admission grade. No UNEDasiss accreditation is needed.',
      citation: citation('recognition'),
    };
  }

  if (diploma.kind === 'NATIONAL' && ACCREDITATION_ONLY.has(country)) {
    return {
      value: 'direct',
      reason: `Your system (${country}) is in the UNEDasiss group that needs no homologación: request the accreditation with the Calificación de Acceso. You must have finished the secondary studies that give access to university at home. PCE exams raise the admission grade — at least two weighted subjects is the usual advice for the systems in this group; each university’s admission criteria still apply, and a few universities do not use UNEDasiss.`,
      citation: citation('recognition', `UNEDasiss: ${country} accesses through the accreditation`),
    };
  }

  return unknownRecognition(
    `Spain has no automatic equivalence for a ${country || 'foreign'} secondary diploma outside the UNEDasiss reciprocity group. You first need the homologación of your studies to the Spanish Bachillerato — from the Ministry of Education, Vocational Training and Sport, or, if you live in Cataluña, Galicia or the País Vasco, from the competent body of your own community (UNEDasiss neither homologates nor validates titles) — then the UNEDasiss accreditation and at least four PCE exams for a competitive grade. A foreign university degree is homologated separately (also through the community body in those three communities); for a master’s the university assesses the degree itself.`,
    [],
  );
}

// ---------- routes and deadlines ----------

function todayDate(ctx: SpainContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Public universities close international admission around 7 July; after it the next intake is a year later. */
function resolveIntakeYear(profile: Profile, ctx: SpainContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const cutoff = new Date(Date.UTC(year, 6, 7));
  return current.getTime() <= cutoff.getTime() ? year : year + 1;
}

function routes(profile: Profile, ctx: SpainContext): CountryRulesResult['routes'] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const { accreditationOpen, accreditationClose, publishedCycle } = data.curated.deadlines;
  const intake = `${year}-autumn`;

  const add = (into: RouteDeadline[], label: string, date: string) => {
    if (profile.intakeYear || date >= todayIso) {
      into.push({ intake, label, date });
    }
  };

  const accreditation: RouteDeadline[] = [];
  add(
    accreditation,
    'UNEDasiss accreditation: online applications open (the window runs 4 February – 1 December every year)',
    `${year}-${accreditationOpen}`,
  );
  add(
    accreditation,
    'UNEDasiss accreditation: online applications close (1 December)',
    `${year}-${accreditationClose}`,
  );

  if (year === publishedCycle) {
    const { pceRegistration, pceSeptemberRegistration } = data.curated.deadlines;
    add(
      accreditation,
      `UNEDasiss: register for the May–June PCE (deadline ${humanDate(pceRegistration)} 2026)`,
      `${year}-${pceRegistration}`,
    );
    add(
      accreditation,
      `UNEDasiss: register for the September PCE (deadline ${humanDate(pceSeptemberRegistration)} 2026)`,
      `${year}-${pceSeptemberRegistration}`,
    );
  }

  const preEnrolment: RouteDeadline[] = [];
  if (year === publishedCycle) {
    const { admission, documents } = data.curated.deadlines;
    add(
      preEnrolment,
      `Public universities: international admission deadline (${humanDate(admission)} 2026); pending documents accepted until ${humanDate(documents)}`,
      `${year}-${admission}`,
    );
  }

  return [
    {
      name: 'University pre-enrolment (preinscripción) — Spain has no national application',
      url: citation('deadlines').url,
      deadlines: preEnrolment,
    },
    {
      name: 'UNEDasiss accreditation and PCE exams (foreign secondary diplomas)',
      url: citation('deadlines').url,
      deadlines: accreditation,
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
        'Nationality is needed: EU/EEA/Swiss citizens need no visa for a study stay, everyone else needs a student visa for stays over 90 days.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  if (nats.some((code) => EU_EEA_CH[code] === true)) {
    return {
      value: { required: false },
      reason:
        'EU/EEA/Swiss citizens need no visa or study authorisation for a stay over 90 days; they enrol under the same conditions as Spanish students. Stays over three months are registered in the EU citizen registry.',
      citation: citation('visa'),
    };
  }

  const monthly = round2(
    (data.curated.ipremMonth * data.curated.visaMaintenancePercent) / 100,
  );
  return {
    value: { required: true, fundsProof: money(monthly, 'month') },
    reason: `Non-EU/EEA/Swiss students staying more than 90 days need a student visa, requested at the consulate at least two months before the course starts, with proof of ${data.curated.visaMaintenancePercent}% of the IPREM per month — ${euros(monthly)}/month in 2026 — unless the accommodation is paid in advance for the whole stay, plus health insurance, admission and paid enrolment. The visa leads to the TIE residence card, requested within one month of arrival for stays over six months.`,
    citation: citation('iprem', `IPREM 2026: ${euros(data.curated.ipremMonth)}/month, ${euros(data.curated.ipremMonth * 12)}/year`),
  };
}

function languageFloorVerdict(profile: Profile): RuleVerdict<string | null> {
  const diploma = profile.diploma;
  const country = (diploma?.country ?? '').toUpperCase();
  const nats = nationalities(profile);
  const spanishSystem = country !== '' && SPANISH_SPEAKING.has(country);
  const spanishNational = nats.some((code) => SPANISH_SPEAKING.has(code));

  if (spanishSystem || spanishNational) {
    const because =
      spanishSystem && spanishNational
        ? 'Your education system and your nationality are both Spanish-speaking'
        : spanishSystem
          ? 'You come from a Spanish-speaking education system'
          : 'You hold the nationality of a Spanish-speaking country';
    return {
      value: null,
      reason: `${because}, so the Spanish B2 requirement does not apply: the Complutense asks for B2 only from students who are nationals of a non-Spanish-speaking country and also come from a non-Spanish-speaking education system. Individual universities may still ask for proof of level, and English-taught programmes set their own English requirement.`,
      citation: citation('language', 'UCM: B2 only when nationality and education system are both non-Spanish-speaking'),
    };
  }

  if (!diploma && !nats.length) {
    return {
      value: null,
      reason:
        'Add your diploma and your nationality: the Complutense asks for Spanish B2 only from students who are nationals of a non-Spanish-speaking country and also come from a non-Spanish-speaking education system.',
      citation: citation('language'),
      needs: ['diploma', 'nationalities'],
    };
  }

  if (!diploma) {
    return {
      value: null,
      reason:
        'We need your school-leaving diploma: the B2 rule applies only when the education system is also non-Spanish-speaking, so a Spanish-speaking system would exempt you.',
      citation: citation('language'),
      needs: ['diploma'],
    };
  }

  if (!nats.length) {
    return {
      value: null,
      reason:
        'We need your nationality: your education system is not Spanish-speaking, and a national of a Spanish-speaking country is exempt from the B2 rule while everyone else needs it.',
      citation: citation('language'),
      needs: ['nationalities'],
    };
  }

  return {
    value: 'B2 Spanish (institution-level)',
    reason: `You are a national of a non-Spanish-speaking country (${nats.join('/')}) and come from a non-Spanish-speaking education system, so universities require Spanish at B2 — an institutional rule, not a national one; the Complutense sets B2 unless the degree’s report says otherwise and other universities set the same or a different level. DELE, SIELE, Escuelas Oficiales de Idiomas and Madrid-district language-centre certificates are accepted directly; other certificates are checked by UNEDasiss. English-taught programmes require their own English level.`,
    citation: citation('language', 'Universidad Complutense de Madrid: B2 for non-Spanish-speaking nationality and system'),
  };
}

// ---------- entry point ----------

export function evaluateSpain(
  profile: Profile,
  ctx: SpainContext = {},
): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'ES',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(profile),
  };
}

/** Exposed for tests: the community table the fee verdicts read. */
export const SPAIN_COMMUNITIES = data.communities;

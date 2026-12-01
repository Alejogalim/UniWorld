/**
 * Germany country rules (W2.D, first slice). Pure functions over the bundled
 * anabin snapshot and the hand-curated policy block in data/rules/de.json.
 * No network at runtime; the snapshot is refreshed by scripts/build-rules-de.ts.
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
import { nameSimilarity, normalizeText } from '../normalize';
import raw from '../../../data/rules/de.json';
import type {
  DeCase,
  DeCertificate,
  DeData,
  DeInvolvedCertificate,
  DeRule,
  DeRulesFile,
  DeSource,
} from './types';

export interface GermanyContext {
  /** Federal state, e.g. "Baden-Württemberg" or "BW". */
  region?: string;
  institution?: 'public' | 'private';
  /** ISO date; keeps deadline generation deterministic in tests. */
  today?: string;
}

const data = raw as unknown as DeRulesFile;

// ---------- decode the tuple-encoded snapshot once ----------

const CLASSES: RecognitionClass[] = [
  'direct',
  'subject_restricted',
  'foundation_year',
  'unknown',
  'unknown',
  'foundation_year',
];
const ABBREVIATIONS = ['DZG', 'FZG', 'FSP', 'KZG', 'EZLF', 'FFSP'];

function textAt(index: number): string | null {
  return index < 0 ? null : (data.anabin.strings[index] ?? null);
}

function decodeRule(tuple: [number, number, number]): DeRule {
  const [classIndex, years, textIndex] = tuple;
  return {
    a: ABBREVIATIONS[classIndex] ?? '',
    c: CLASSES[classIndex] ?? 'unknown',
    y: years,
    t: textAt(textIndex),
  };
}

function decodeInvolved(tuple: [number, number]): DeInvolvedCertificate {
  return { n: textAt(tuple[0]) ?? '', t: textAt(tuple[1]) };
}

function decodeCase(tuple: [number, number, [number, number, number][], [number, number][]]): DeCase {
  return {
    id: textAt(tuple[0]) ?? '',
    t: textAt(tuple[1]),
    rules: tuple[2].map(decodeRule),
    i: tuple[3].map(decodeInvolved),
  };
}

const CERTIFICATES: DeCertificate[] = data.anabin.certificates.map((tuple) => ({
  n: textAt(tuple[0]) ?? '',
  k: textAt(tuple[1]) ?? '',
  cc: tuple[2],
  t: textAt(tuple[3]),
  g: tuple[4].map(decodeCase),
}));

const BY_COUNTRY = new Map<string, DeCertificate[]>();
for (const certificate of CERTIFICATES) {
  if (!certificate.cc) continue;
  const list = BY_COUNTRY.get(certificate.cc) ?? [];
  list.push(certificate);
  BY_COUNTRY.set(certificate.cc, list);
}

const DATA: DeData = {
  effectiveYear: data.effectiveYear,
  retrievedAt: data.retrievedAt,
  sources: data.sources,
  curated: data.curated,
  certificates: CERTIFICATES,
};

/** Exposed for the data-integrity test; evaluated once. */
export const GERMANY_DATA: DeData = DATA;

// ---------- helpers ----------

const EU_EEA_CH = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO', 'CH',
]);

function citation(key: keyof DeData['sources'], note?: string): RuleCitation {
  const source: DeSource = data.sources[key];
  return {
    url: source.url,
    effectiveYear: source.effectiveYear,
    ...(note ? { note } : {}),
  };
}

function clamp(value: string, max = 320): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

function nationalities(profile: Profile): string[] {
  const list = profile.nationalities ?? [];
  return [...new Set(list.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)))];
}

function isBadenWuerttemberg(region: string | undefined): boolean {
  if (!region) return false;
  const normalized = normalizeText(region);
  return (
    normalized === 'bw' ||
    normalized === 'de bw' ||
    (normalized.includes('baden') && /wurttemberg|wuerttemberg/.test(normalized))
  );
}

function money(amount: number, period: Money['period']): Money {
  return { amount, currency: 'EUR', period };
}

function caseCondition(kase: DeCase): string | null {
  for (const involved of kase.i) if (involved.t) return involved.t;
  for (const rule of kase.rules) if (rule.t) return rule.t;
  return kase.t;
}

function findCertificate(
  countryCode: string,
  pattern: RegExp,
): DeCertificate | undefined {
  return (BY_COUNTRY.get(countryCode) ?? []).find((certificate) => pattern.test(certificate.n));
}

// ---------- fees ----------

function feeVerdicts(
  profile: Profile,
  ctx: GermanyContext,
): { feeStatus: RuleVerdict<FeeStatus>; defaultFee: RuleVerdict<Money | null> } {
  const nats = nationalities(profile);
  const { publicTuition, bwNonEuTuition, semesterContribution } = DATA.curated.fees;
  const contributions = `€${semesterContribution[0]}–${semesterContribution[1]}`;
  const contributionNote = `A semester contribution of ${contributions} also applies to every student (not tuition).`;

  if (!nats.length) {
    return {
      feeStatus: {
        value: 'unknown',
        reason: 'Nationality is needed to decide between EU/EEA and non-EU tuition.',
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

  const home = nats.includes('DE');
  const eu = nats.some((code) => EU_EEA_CH.has(code));
  const status: FeeStatus = home ? 'home' : eu ? 'eu' : 'international';
  const privateHei = ctx.institution === 'private';
  const bw = isBadenWuerttemberg(ctx.region);

  if (privateHei) {
    return {
      feeStatus: {
        value: status,
        reason: `Private higher education institutions set their own tuition; there is no national default. ${contributionNote}`,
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
        reason: `German nationals pay no tuition at public HEIs. ${contributionNote}`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(publicTuition, 'semester'),
        reason: 'Public HEI tuition is €0 per semester; the semester contribution is not tuition.',
        citation: citation('fees'),
      },
    };
  }

  if (eu) {
    return {
      feeStatus: {
        value: 'eu',
        reason: `EU/EEA nationals pay no tuition at public HEIs; Swiss nationals are treated the same under the Freizügigkeitsabkommen, subject to its conditions. ${contributionNote}`,
        citation: citation('fees'),
      },
      defaultFee: {
        value: money(publicTuition, 'semester'),
        reason: 'Public HEI tuition is €0 per semester for EU/EEA/Swiss nationals.',
        citation: citation('fees'),
      },
    };
  }

  if (bw) {
    return {
      feeStatus: {
        value: 'international',
        reason: `Non-EU/EEA students at Baden-Württemberg public HEIs pay €${bwNonEuTuition} per semester (LHGebG exemptions apply; Swiss nationals fall under the Freizügigkeitsabkommen, subject to its conditions). ${contributionNote}`,
        citation: citation('bwFees'),
      },
      defaultFee: {
        value: money(bwNonEuTuition, 'semester'),
        reason: 'Baden-Württemberg charges non-EU/EEA students €1,500 per semester at public HEIs.',
        citation: citation('bwFees'),
      },
    };
  }

  return {
    feeStatus: {
      value: 'international',
      reason: `Most public HEIs charge no tuition; Bavaria lets some universities (e.g. TUM) charge non-EU students, so check the programme. ${contributionNote}`,
      citation: citation('fees'),
    },
    defaultFee: {
      value: money(publicTuition, 'semester'),
      reason: 'Public HEI tuition is €0 per semester outside Baden-Württemberg and the Bavarian fee programmes.',
      citation: citation('fees'),
    },
  };
}

// ---------- recognition ----------

function unknownRecognition(reason: string, needs: ProfileField[]): RuleVerdict<RecognitionClass> {
  return { value: 'unknown', reason, citation: citation('recognition'), needs };
}

/**
 * Language names as IB writes them in a DP subject title. Schools write the
 * title in their own language — "English A: Literature" (IBO English), "Español
 * A: Literatura" and "Lengua A: Literatura" (IBO Spanish curriculum),
 * "Deutsch A: Literatur" (KMK GIB decision names Deutsch, Geschichte, Biologie,
 * Chemie and Mathematik). normalizeText strips the accents, so "Español" arrives
 * as "espanol".
 */
const LANGUAGE_NAMES = [
  // IB English titles
  'language', 'english', 'spanish', 'french', 'german', 'italian', 'japanese', 'chinese',
  'russian', 'arabic', 'portuguese', 'korean', 'hindi', 'dutch', 'swedish', 'danish',
  'norwegian', 'finnish', 'polish', 'greek', 'hebrew', 'turkish', 'czech', 'ukrainian',
  'persian', 'thai', 'vietnamese', 'indonesian', 'malay', 'latin',
  // IBO Spanish titles
  'lengua', 'ingles', 'espanol', 'frances', 'aleman', 'italiano', 'japones', 'chino', 'ruso',
  'arabe', 'portugues', 'coreano', 'neerlandes', 'sueco', 'danes', 'noruego', 'finlandes',
  'polaco', 'griego', 'hebreo', 'turco', 'checo', 'ucraniano', 'persa', 'tailandes',
  'vietnamita', 'indonesio', 'malayo',
  // IBO German titles
  'sprache', 'englisch', 'deutsch', 'franzosisch', 'spanisch', 'italienisch', 'japanisch',
  'chinesisch', 'russisch', 'arabisch', 'portugiesisch', 'koreanisch', 'niederlandisch',
  'schwedisch', 'danisch', 'norwegisch', 'finnisch', 'polnisch', 'griechisch', 'hebraisch',
  'turkisch', 'tschechisch', 'ukrainisch', 'persisch', 'thailandisch', 'vietnamesisch',
  'indonesisch', 'malaiisch', 'latein',
];

const LANGUAGE_ALTERNATION = [...new Set(LANGUAGE_NAMES)].join('|');

/** Any language name on its own ("Spanish", "Español", "Deutsch"). */
const LANGUAGE_WORDS = new RegExp(`\\b(?:${LANGUAGE_ALTERNATION})\\b`);

/**
 * A language name followed by the IB's own A/B marker: "English A", "Español
 * A: Literatura", "Deutsch B". The marker is the same letter in every language.
 */
const LANGUAGE_WITH_KIND = new RegExp(`\\b(?:${LANGUAGE_ALTERNATION})\\s+([ab])\\b`);

function ibLanguageKind(name: string): 'A' | 'B' | null {
  const value = normalizeText(name);
  const words = value.split(' ').filter(Boolean);
  const last = words[words.length - 1];
  // "Language A: literature", "Lengua A: Literatura", "Sprache A: Literatur";
  // the group-1 word order also appears as "A: language and literature".
  const explicitA =
    /\b(language|lengua|sprache)\s+a\b/.test(value) || /\ba (language|literature)\b/.test(value);
  const explicitB =
    /\b(language|lengua|sprache)\s+b\b/.test(value) || /\bb (language|literature)\b/.test(value);
  const abInitio = /\bab initio\b/.test(value);
  const named = value.match(LANGUAGE_WITH_KIND)?.[1];
  const trailing = words.length > 1 && (last === 'a' || last === 'b') ? last : null;
  // The §1a sixth-subject list (Classical Greek, Computer Science, ...) never
  // makes a language group, whatever its name mentions.
  if (!explicitA && !explicitB && !abInitio && OPTIONAL_SUBJECT.test(value)) return null;
  if (abInitio) return 'B';
  if (explicitA) return 'A';
  if (explicitB) return 'B';
  if (named) return named === 'a' ? 'A' : 'B';
  if (trailing) return trailing === 'a' ? 'A' : 'B';
  if (!LANGUAGE_WORDS.test(value)) return null;
  // A named language with no A/B marker ("Spanish", "Español") is a Language B study.
  return 'B';
}

/** Mathematics in English, Spanish ("Matemáticas") and German ("Mathematik"). */
const MATH_SUBJECT = /\b(math|matemat|mathemat)/i;
/** KMK §1a lists exactly Biology, Chemistry and Physics as the natural science. */
const SCIENCE_SUBJECT = /\b(biology|chemistry|physics|biologia|quimica|fisica|biologie|chemie|physik)\b/i;
/** KMK §1a social sciences; the IB titles differ slightly from the KMK wording. */
const SOCIAL_SUBJECT =
  /\b(history|geography|economics|psychology|philosophy|social( and cultural)? anthropology|business( and)? management|global politics|historia|geografia|economia|psicologia|filosofia|antropologia social y cultural|gestion empresarial|politica global|geschichte|geografie|geographie|wirtschaft|wirtschaftswissenschaften|volkswirtschaftslehre|betriebswirtschaftslehre|psychologie|philosophie|sozialanthropologie|kulturanthropologie|politik|globale politik)\b/i;
/**
 * KMK §1a lets the sixth subject be one of these instead; they satisfy no
 * subject group, so an unlisted name here is not one the rules could not read.
 * Environmental Systems, Computer Science, Sports Science and Design Technology
 * stay here even though the IB files them under Sciences or Individuals and
 * Societies: KMK §1a accepts only Biology, Chemistry and Physics as the
 * natural science and only History…Global Politics as the social science.
 */
const OPTIONAL_SUBJECT =
  /\b(art|arts|artes visuales|bildende kunst|kunst|design|music|musica|musik|theatre arts|theater arts|teatro|theater|film|cine|tanz|danza|literature and performance|literatura y representacion teatral|literatur und auffuhrung|latin|latein|classical greek|general chemistry|applied chemistry|environmental systems|sistemas ambientales|umweltsysteme|computer science|informatica|informatik|design technology|tecnologia del diseno|world religions|religiones del mundo|weltreligionen|sports? exercise and health science|ciencias del deporte|digital society|sociedad digital|tecnologia de la informacion)\b/i;

/**
 * The group tests run on the normalized title: a Spanish or German name keeps
 * its accent in the profile ("Biología", "Matemáticas", "Wirtschaft"), so the
 * raw string would hide the group it belongs to.
 */
const isMathSubject = (name: string): boolean => MATH_SUBJECT.test(normalizeText(name));
const isScienceSubject = (name: string): boolean => SCIENCE_SUBJECT.test(normalizeText(name));
const isSocialSubject = (name: string): boolean => SOCIAL_SUBJECT.test(normalizeText(name));
const isOptionalSubject = (name: string): boolean => OPTIONAL_SUBJECT.test(normalizeText(name));

function isLanguageSubject(name: string): boolean {
  return ibLanguageKind(name) !== null;
}

function ibRecognition(
  profile: Profile,
  diploma: NonNullable<Profile['diploma']>,
): RuleVerdict<RecognitionClass> {
  const subjects = profile.grades?.ib?.subjects;
  if (!subjects?.length) {
    return unknownRecognition(
      'Add your six IB subjects with level and score to check the KMK IB conditions.',
      ['subjects'],
    );
  }

  const rules = DATA.curated.ib;
  const languageSubjects = subjects.filter((subject) => isLanguageSubject(subject.name));
  const languages = languageSubjects.length;
  const maths = subjects.filter((subject) => isMathSubject(subject.name));
  const sciences = subjects.filter((subject) => isScienceSubject(subject.name));
  const social = subjects.filter((subject) => isSocialSubject(subject.name));
  const higherLevel = subjects.filter((subject) => subject.level === 'HL');
  // Names the rules cannot place in any subject group (another language's label,
  // a typo, a title written differently): the missing groups are then not proof.
  const unread = subjects.filter(
    (subject) =>
      ibLanguageKind(subject.name) === null &&
      !isMathSubject(subject.name) &&
      !isScienceSubject(subject.name) &&
      !isSocialSubject(subject.name) &&
      !isOptionalSubject(subject.name),
  );
  const advancedLanguage = languageSubjects.some(
    (subject) =>
      ibLanguageKind(subject.name) === 'A' ||
      (ibLanguageKind(subject.name) === 'B' && subject.level === 'HL'),
  );

  const below = subjects.filter((subject) => subject.score < rules.minGrade);
  let gradesOk = below.length === 0;
  if (below.length === 1 && below[0].score === 3) {
    const total = subjects.reduce((sum, subject) => sum + subject.score, 0);
    const compensator = subjects.some(
      (subject) =>
        subject !== below[0] &&
        subject.score >= rules.compensationGrade &&
        // KMK §1d: "another subject of at least the same level of difficulty".
        (subject.level === 'HL' || subject.level === below[0].level),
    );
    gradesOk = compensator && total >= rules.compensationTotal;
  }

  const missing: string[] = [];
  const groupMissing: string[] = [];
  if (subjects.length < rules.subjects) missing.push(`${rules.subjects} subjects (you listed ${subjects.length})`);
  if (languages < rules.languages) groupMissing.push('two languages (A or B)');
  if (languages >= rules.languages && !advancedLanguage) {
    groupMissing.push('an advanced language (Language A or Language B HL)');
  }
  if (!maths.length) groupMissing.push('mathematics');
  if (!sciences.length) groupMissing.push('a natural science (Biology, Chemistry or Physics)');
  if (!social.length) groupMissing.push('a social science');
  missing.push(...groupMissing);
  if (higherLevel.length < rules.hlSubjects) missing.push(`${rules.hlSubjects} Higher Level subjects`);
  if (!gradesOk) missing.push(`at least grade ${rules.minGrade} in every subject`);

  const examYear = diploma.examYear ?? DATA.effectiveYear;
  const mathsHigher = maths.some((subject) => subject.level === 'HL');
  const scienceHigher = sciences.some((subject) => subject.level === 'HL');

  // A missing group is only a failed condition when every subject is readable:
  // an unreadable name may be the very subject that group needs.
  if (groupMissing.length > 0 && unread.length > 0) {
    return unknownRecognition(
      `I could not match ${unread.map((subject) => `"${subject.name}"`).join(', ')} to an IB subject group, so the KMK conditions cannot be checked. Check the subject names (for example "English A: Literature", "Spanish B", "Mathematics: Analysis and Approaches", "Biology", "History" — or in Spanish/German "Español A: Literatura", "Inglés B", "Matemáticas: Análisis y Enfoques", "Biología", "Historia"; "Deutsch A: Literatur", "Englisch B", "Mathematik: Analysis und Ansätze", "Biologie", "Geschichte").`,
      ['subjects'],
    );
  }

  if (missing.length) {
    return {
      value: 'foundation_year',
      reason: `IB Diploma does not meet the KMK conditions: ${missing.join(', ')}. Without them KMK §2 sends you to the Feststellungsprüfung/Studienkolleg.`,
      citation: citation('ib', 'KMK IB agreement, §1 and §2'),
    };
  }

  if (!mathsHigher && !scienceHigher) {
    return {
      value: 'foundation_year',
      reason:
        'IB Diploma misses KMK §1b: at least one Higher Level subject must be mathematics or a natural science. Without it the route is the Feststellungsprüfung/Studienkolleg.',
      citation: citation('ib', 'KMK IB agreement, §1b'),
    };
  }

  if (mathsHigher) {
    return {
      value: 'direct',
      reason:
        'IB Diploma meets the KMK 2022 conditions (six subjects incl. two languages, mathematics, a natural science and a social science, grades ≥4, three HL) and mathematics is Higher Level: direct access to all subjects.',
      citation: citation('ib', 'KMK IB agreement, §1; anabin IB-BV01'),
    };
  }

  if (examYear <= 2020) {
    return {
      value: 'direct',
      reason:
        'IB Diploma meets the KMK conditions; up to and including examination year 2020, Mathematics SL with a Higher Level natural science gives general access.',
      citation: citation('ib', 'KMK IB agreement, footnotes 3 and 4'),
    };
  }

  return {
    value: 'subject_restricted',
    reason:
      'IB Diploma meets the KMK conditions, but mathematics is Standard Level. Since examination year 2021 that gives subject-specific access (mathematical/scientific/technical fields) unless the school is listed in KMK Annex 1 or 2, which a profile cannot show — confirm the school list.',
    citation: citation('ib', 'KMK IB agreement, §1b and footnote 3; anabin IB-BV02a/IB-BV02b'),
  };
}

function usRecognition(profile: Profile): RuleVerdict<RecognitionClass> {
  const hsd = findCertificate('US', /high school diploma/i);
  if (!hsd) {
    return unknownRecognition('anabin has no US High School Diploma entry in the snapshot.', ['diploma']);
  }

  const exams = profile.grades?.ap?.exams ?? [];
  const qualifying = exams.filter((exam) => exam.score >= 3);
  const hasMaths = qualifying.some((exam) => /calculus/i.test(exam.name));
  const hasScience = qualifying.some((exam) => /biology|chemistry|physics/i.test(exam.name));
  const hasLanguage = qualifying.some((exam) =>
    /french|spanish|latin|german|english literature|english language/i.test(exam.name),
  );
  const years = profile.universityYearsCompleted ?? 0;
  if (years >= 2 && profile.priorDegree) {
    return {
      value: 'direct',
      reason:
        'US High School Diploma plus an Associate degree and two completed college years: anabin USA-BV09 gives direct access to all subjects.',
      citation: citation('recognition', 'anabin USA-BV09'),
    };
  }
  if (years >= 2) {
    return {
      value: 'direct',
      reason:
        'US High School Diploma plus two completed college years: anabin USA-BV02 gives direct access when the two years cover five general subjects across three consecutive levels. A profile cannot show the subject spread, so confirm the transcript.',
      citation: citation('recognition', 'anabin USA-BV02'),
    };
  }

  if (qualifying.length >= 4 && hasMaths && hasScience && hasLanguage) {
    return {
      value: 'subject_restricted',
      reason:
        'US High School Diploma plus four AP exams with grade ≥3 covering mathematics, a natural science and a language: anabin USA-BV07 grants subject-restricted direct access. Verify the score report and the fourth subject group.',
      citation: citation('recognition', 'anabin USA-BV07'),
    };
  }

  const gpa = profile.grades?.us?.gpaUnweighted;
  if (gpa !== undefined && gpa < 3) {
    return {
      value: 'unknown',
      reason: `US High School Diploma alone does not open university access; anabin USA-BV01 requires an unweighted GPA of at least 3.0 for the Studienkolleg route, and your GPA is ${gpa}. Four qualifying AP exams would open the subject-restricted route.`,
      citation: citation('recognition', 'anabin USA-BV01 and USA-BV07'),
    };
  }

  const missingAp = qualifying.length
    ? 'the AP set is incomplete (needs four exams ≥3 incl. calculus, a natural science and a language)'
    : 'no AP exams are recorded';
  return {
    value: 'foundation_year',
    reason: `US High School Diploma: ${missingAp}. anabin USA-BV01 sends HSD holders to the Feststellungsprüfung/Studienkolleg when the unweighted GPA is at least 3.0; four qualifying AP exams (USA-BV07) give subject-restricted direct access instead.`,
    citation: citation('recognition', 'anabin USA-BV01 and USA-BV07'),
  };
}

/**
 * anabin states the Saber 11 thresholds in the involved-certificate comment
 * (40 points until March 2014, 200 from August 2014); read them from the data.
 */
function colombiaSaberThreshold(
  condition: string | null,
  examYear: number | undefined,
): number | null {
  if (!condition) return null;
  const values = [...condition.matchAll(/mindestens\s+(\d+)\s+Punkte/gi)].map((match) =>
    Number(match[1]),
  );
  if (!values.length) return null;
  return examYear !== undefined && examYear <= 2013 ? values[0] : values[values.length - 1];
}

function colombiaRecognition(
  profile: Profile,
  diploma: NonNullable<Profile['diploma']>,
): RuleVerdict<RecognitionClass> {
  const certificate =
    findCertificate('CO', /bachiller académico/i) ?? findCertificate('CO', /bachiller/i);
  if (!certificate) {
    return unknownRecognition('anabin has no Colombian Bachiller entry in the snapshot.', ['diploma']);
  }

  const exam = diploma.nationalExam;
  const saberTaken = exam ? /saber|examen de estado/i.test(exam.name) : false;
  const score = saberTaken ? exam?.value : undefined;
  const years = profile.universityYearsCompleted;
  const caseGroup = certificate.g.find((kase) => kase.id === 'COL-BV01') ?? certificate.g[0];
  const condition = caseGroup ? caseCondition(caseGroup) : null;
  const conditionNote = condition ? ` Anabin adds: ${clamp(condition)}` : '';
  const threshold = colombiaSaberThreshold(condition, diploma.examYear);
  const needs: ProfileField[] = [];
  if (years === undefined) needs.push('universityYearsCompleted');
  if (!saberTaken || score === undefined) needs.push('diploma');

  if (
    years !== undefined &&
    years >= 1 &&
    score !== undefined &&
    threshold !== null &&
    score >= threshold
  ) {
    return {
      value: 'subject_restricted',
      reason: `anabin COL-BV01: Bachiller plus Saber 11 (score ${score}, at least ${threshold} for this exam year) plus one completed university year, so subject-restricted direct access in the previous subject area (FZG).${conditionNote}`,
      citation: citation('recognition', `anabin ${caseGroup?.id ?? 'COL-BV01'}`),
    };
  }

  if (score !== undefined && threshold !== null && score < threshold) {
    return {
      value: 'foundation_year',
      reason: `anabin COL-BV01: Saber 11 score ${score} is below the ${threshold} anabin requires for this exam year, so direct access is closed and the route is the Feststellungsprüfung/Studienkolleg.${conditionNote}`,
      citation: citation('recognition', `anabin ${caseGroup?.id ?? 'COL-BV01'}`),
    };
  }

  return {
    value: 'foundation_year',
    reason: `anabin COL-BV01: as a school leaver the route is the Feststellungsprüfung/Studienkolleg; with Saber 11 and one completed university year the same case gives subject-restricted direct access.${conditionNote}`,
    citation: citation('recognition', `anabin ${caseGroup?.id ?? 'COL-BV01'}`),
    ...(needs.length ? { needs } : {}),
  };
}

function germanRecognition(diploma: NonNullable<Profile['diploma']>): RuleVerdict<RecognitionClass> {
  const name = normalizeText(diploma.name ?? '');
  if (!name) {
    return unknownRecognition(
      'Tell us which German certificate you hold (Abitur or Fachhochschulreife).',
      ['diploma'],
    );
  }
  if (/abitur|allgemeine hochschulreife/.test(name)) {
    return {
      value: 'direct',
      reason: 'German Abitur / allgemeine Hochschulreife gives direct access to all subjects.',
      citation: citation('germanAbitur'),
    };
  }
  if (/fachhochschulreife/.test(name)) {
    return {
      value: 'subject_restricted',
      reason: 'German Fachhochschulreife gives subject-restricted access (Fachhochschule / related fields).',
      citation: citation('germanAbitur'),
    };
  }
  return unknownRecognition(
    `Unrecognised German certificate "${diploma.name}". Tell us whether it is Abitur or Fachhochschulreife.`,
    ['diploma'],
  );
}

interface CaseOutcome {
  cls: RecognitionClass;
  kase: DeCase;
}

const CASE_RANK: Record<RecognitionClass, number> = {
  direct: 0,
  subject_restricted: 1,
  foundation_year: 2,
  one_year_study: 3,
  unknown: 4,
};

/** Case groups that depend on already holding another degree (e.g. an Associate Degree). */
const DEGREE_CERTIFICATE =
  /associate degree|bachelor|licenciado|título profesional|maestr[ií]a|master|doctorado|diplomado|ingeniero|t[eé]cnico superior|postgrado|studienabschluss|degree/i;

/** Everything anabin says about a case, lowercased, for requirement matching. */
function caseText(kase: DeCase): string {
  return [kase.t ?? '', ...kase.i.map((involved) => `${involved.n} ${involved.t ?? ''}`), ...kase.rules.map((rule) => rule.t ?? '')]
    .join('\n')
    .toLowerCase();
}

/**
 * An exam the case needs beyond the certificate itself, when the profile does
 * not record it. Returns the human label of the missing exam, or null.
 */
function missingExam(kase: DeCase, diploma: NonNullable<Profile['diploma']>): string | null {
  const text = caseText(kase);
  const examName = diploma.nationalExam?.name ?? '';
  const examValue = diploma.nationalExam?.value;
  if (/joint entrance examination/.test(text) && !/jee|joint entrance/i.test(examName)) {
    return 'the JEE Main and Advanced';
  }
  if (/pruebas de acceso a la universidad|evaluaci[oó]n de bachillerato/.test(text)) {
    const label = /evaluaci[oó]n de bachillerato/.test(text) ? 'the EvAU' : 'the PAU';
    return /pau|evau|selectividad|evaluaci[oó]n de bachillerato/i.test(examName) ? null : label;
  }
  if (text.includes('gaokao')) {
    if (!/gaokao/i.test(examName)) return 'the gaokao';
    const percent = text.match(/(\d+)\s*%/);
    if (percent && typeof examValue === 'number' && examValue < Number(percent[1])) {
      return `a gaokao score of at least ${percent[1]}%`;
    }
  }
  return null;
}

/** Cases needing a Studienbescheinigung cannot apply to a school leaver. */
function requiresEnrollment(kase: DeCase): boolean {
  return /studienbescheinigung/i.test(caseText(kase));
}

/** A "key-university" / 211 enrolment cannot be read from the profile, so such cases are not claimed. */
function requiresKeyUniversity(kase: DeCase): boolean {
  const text = caseText(kase);
  return /key-university|211-hochschule/.test(text) && !/nicht\s+"?key-university/.test(text);
}

/** Class a case would give this student, ignoring exam/document requirements. */
function projectedClass(kase: DeCase, yearsCompleted: number): RecognitionClass {
  if (kase.rules.some((rule) => rule.c === 'direct' && rule.y === 0)) return 'direct';
  if (kase.rules.some((rule) => rule.c === 'subject_restricted' && rule.y === 0)) {
    return 'subject_restricted';
  }
  const done = kase.rules.filter(
    (rule) => (rule.c === 'direct' || rule.c === 'subject_restricted') && rule.y > 0 && yearsCompleted >= rule.y,
  );
  if (done.some((rule) => rule.c === 'direct')) return 'direct';
  if (done.length) return 'subject_restricted';
  if (kase.rules.some((rule) => rule.c === 'foundation_year')) return 'foundation_year';
  if (kase.rules.some((rule) => rule.c === 'direct' || rule.c === 'subject_restricted')) {
    return 'one_year_study';
  }
  return 'unknown';
}

interface CaseSearch {
  /** Best case whose requirements the profile meets. */
  outcome: CaseOutcome | null;
  /** Better case blocked by a missing exam or an unverifiable requirement. */
  unlock: { cls: RecognitionClass; kase: DeCase; label: string } | null;
  /** Case to quote when nothing is eligible. */
  fallback: DeCase | null;
}

/**
 * Best case anabin offers for this certificate, given how much university study
 * the student has and which exam their diploma records.
 */
function bestCase(
  certificate: DeCertificate,
  hasDegree: boolean,
  yearsCompleted: number,
  diploma: NonNullable<Profile['diploma']>,
): CaseSearch {
  let best: CaseOutcome | null = null;
  let blocked: { cls: RecognitionClass; kase: DeCase; label: string } | null = null;
  for (const kase of certificate.g) {
    if (!hasDegree && kase.i.some((involved) => DEGREE_CERTIFICATE.test(involved.n))) continue;
    const cls = projectedClass(kase, yearsCompleted);
    const label = requiresKeyUniversity(kase)
      ? 'enrolment at a key/211 university'
      : requiresEnrollment(kase) && yearsCompleted < 1
        ? 'a Studienbescheinigung from a recognised university'
        : missingExam(kase, diploma);
    if (label) {
      if (!blocked || CASE_RANK[cls] < CASE_RANK[blocked.cls]) blocked = { cls, kase, label };
      continue;
    }
    if (!best || CASE_RANK[cls] < CASE_RANK[best.cls]) best = { cls, kase };
  }
  const unlock =
    blocked && (!best || CASE_RANK[blocked.cls] < CASE_RANK[best.cls]) ? blocked : null;
  return { outcome: best, unlock, fallback: unlock?.kase ?? best?.kase ?? certificate.g[0] ?? null };
}

/** The anabin class behind an `unknown` outcome: KZG means no access, EZLF an individual decision. */
function noAccessNote(kase: DeCase): string {
  const abbreviations = kase.rules.map((rule) => rule.a);
  if (abbreviations.includes('EZLF')) {
    return ' anabin decides this case individually (EZLF): ask the university or the ZAB.';
  }
  if (abbreviations.includes('KZG')) {
    return ' This certificate does not open university access (KZG).';
  }
  return ' anabin lists no admission class for this case: ask the university or the ZAB.';
}

function genericRecognition(
  profile: Profile,
  diploma: NonNullable<Profile['diploma']>,
): RuleVerdict<RecognitionClass> {
  const country = (diploma.country ?? '').toUpperCase();
  const certificates = BY_COUNTRY.get(country) ?? [];
  if (!certificates.length) {
    return unknownRecognition(
      `No anabin school-leaving certificate is bundled for ${country || 'this country'}; tell us the diploma name so we can match it.`,
      ['diploma'],
    );
  }

  let certificate: DeCertificate | undefined;
  const name = diploma.name?.trim();
  if (name) {
    let bestScore = 0;
    for (const candidate of certificates) {
      const score = nameSimilarity(name, candidate.n);
      if (score > bestScore) {
        bestScore = score;
        certificate = candidate;
      }
    }
    if (bestScore < 0.5) certificate = undefined;
  } else if (certificates.length === 1) {
    certificate = certificates[0];
  }

  if (!certificate) {
    return unknownRecognition(
      name
        ? `No anabin certificate for ${country} matches "${name}" closely enough; tell us the exact certificate name.`
        : `anabin lists ${certificates.length} certificates for ${country}; tell us which diploma you hold.`,
      ['diploma'],
    );
  }

  const search = bestCase(
    certificate,
    profile.priorDegree === true,
    profile.universityYearsCompleted ?? 0,
    diploma,
  );
  const unlockLabel = search.unlock
    ? `${search.unlock.label.charAt(0).toUpperCase()}${search.unlock.label.slice(1)}`
    : '';
  const unlockNote = search.unlock
    ? ` ${unlockLabel} would unlock case ${search.unlock.kase.id} (${search.unlock.cls}).`
    : '';

  if (!search.outcome) {
    const fallback = search.fallback;
    if (!fallback) {
      return unknownRecognition(`anabin ${certificate.n} has no case groups.`, ['diploma']);
    }
    const condition = caseCondition(fallback);
    const detail = condition ? `: ${clamp(condition)}` : '.';
    return {
      value: 'foundation_year',
      reason: `anabin ${certificate.n}, case ${fallback.id}${detail} No case whose requirements the profile records is published.${unlockNote} The school-leaver route is the Feststellungsprüfung/Studienkolleg.`,
      citation: citation('recognition', `anabin ${certificate.n}, ${fallback.id}`),
      needs: ['diploma'],
    };
  }

  const outcome = search.outcome;
  const condition = caseCondition(outcome.kase);
  const detail = condition ? `: ${clamp(condition)}` : '. Anabin publishes no further condition text.';
  const reason =
    outcome.cls === 'unknown'
      ? `anabin ${certificate.n}, case ${outcome.kase.id}${detail}${noAccessNote(outcome.kase)}${unlockNote}`
      : `anabin ${certificate.n}, case ${outcome.kase.id}${detail}${unlockNote}`;

  return {
    value: outcome.cls,
    reason,
    citation: citation('recognition', `anabin ${certificate.n}, ${outcome.kase.id}`),
    ...(search.unlock ? { needs: ['diploma' as ProfileField] } : {}),
  };
}

function recognitionVerdict(profile: Profile): RuleVerdict<RecognitionClass> {
  const diploma = profile.diploma;
  if (!diploma) {
    return unknownRecognition(
      'Add your school-leaving diploma (kind, country, name) to check German recognition.',
      ['diploma'],
    );
  }

  if (diploma.kind === 'IB') return ibRecognition(profile, diploma);

  const country = (diploma.country ?? '').toUpperCase();
  if (diploma.kind === 'US_HSD' || diploma.kind === 'AP' || country === 'US') {
    return usRecognition(profile);
  }
  if (country === 'CO') return colombiaRecognition(profile, diploma);
  if (country === 'DE') return germanRecognition(diploma);
  return genericRecognition(profile, diploma);
}

// ---------- routes and deadlines ----------

/** `ctx.today` when it parses, otherwise the current date, so both the year and the window agree. */
function todayDate(ctx: GermanyContext): Date {
  if (!ctx.today) return new Date();
  const parsed = new Date(ctx.today);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function resolveIntakeYear(profile: Profile, ctx: GermanyContext): number {
  if (profile.intakeYear) return profile.intakeYear;
  const current = todayDate(ctx);
  const year = current.getUTCFullYear();
  const winterDeadline = new Date(Date.UTC(year, 6, 15));
  return current.getTime() <= winterDeadline.getTime() ? year : year + 1;
}

function deadlinesFor(
  label: string,
  profile: Profile,
  ctx: GermanyContext,
  summer: boolean,
): RouteDeadline[] {
  const year = resolveIntakeYear(profile, ctx);
  const todayIso = todayDate(ctx).toISOString().slice(0, 10);
  const out: RouteDeadline[] = [];
  if (summer) {
    const date = `${year}-${DATA.curated.deadlines.summerEnd}`;
    if (profile.intakeYear || date >= todayIso) {
      out.push({ intake: `${year}-spring`, label: `${label}: summer semester`, date });
    }
  }
  const winterDate = `${year}-${DATA.curated.deadlines.winterEnd}`;
  if (profile.intakeYear || winterDate >= todayIso) {
    out.push({ intake: `${year}-autumn`, label: `${label}: winter semester`, date: winterDate });
  }
  return out;
}

function routes(profile: Profile, ctx: GermanyContext): CountryRulesResult['routes'] {
  return [
    {
      name: 'uni-assist',
      url: data.sources.uniAssist.url,
      deadlines: deadlinesFor('uni-assist', profile, ctx, true),
    },
    {
      name: 'Direct application to the university',
      url: data.sources.directApplication.url,
      deadlines: deadlinesFor('Direct application', profile, ctx, true),
    },
    {
      name: 'Hochschulstart (medicine, dentistry, veterinary medicine, pharmacy)',
      url: data.sources.hochschulstart.url,
      deadlines: deadlinesFor('Hochschulstart', profile, ctx, false),
    },
  ];
}

// ---------- visa and language ----------

function visaVerdict(profile: Profile): RuleVerdict<{ required: boolean | null; fundsProof?: Money }> {
  const nats = nationalities(profile);
  if (!nats.length) {
    return {
      value: { required: null },
      reason:
        'Nationality is needed: EU/EEA/Swiss citizens need no student visa; everyone else needs a residence permit under §16b AufenthG.',
      citation: citation('visa'),
      needs: ['nationalities'],
    };
  }

  const exempt = nats.some((code) => code === 'DE' || EU_EEA_CH.has(code));
  if (exempt) {
    return {
      value: { required: false },
      reason: 'EU/EEA/Swiss nationals do not need a student visa or residence permit for study in Germany.',
      citation: citation('visa'),
    };
  }

  return {
    value: {
      required: true,
      fundsProof: money(DATA.curated.visa.fundsProofYear, 'year'),
    },
    reason: `Non-EU/EEA students need a student visa and a residence permit under §16b AufenthG. Proof of funds is €${DATA.curated.visa.fundsProofYear}/year (€${DATA.curated.visa.fundsProofMonth}/month, e.g. a blocked account).`,
    citation: citation('funds'),
  };
}

function languageFloorVerdict(): RuleVerdict<string | null> {
  return {
    value: null,
    reason:
      'Germany sets no national language floor: most programmes teach in German (often B2/DSH-2 or TestDaF 4×4 for admission), international programmes set their own English requirement, so check the programme.',
    citation: citation('language'),
  };
}

// ---------- entry point ----------

/**
 * Deterministic German country rules. Returns `null` only when called from the
 * dispatcher for a country without rules; Germany always answers.
 */
export function evaluateGermany(profile: Profile, ctx: GermanyContext = {}): CountryRulesResult {
  const { feeStatus, defaultFee } = feeVerdicts(profile, ctx);
  return {
    country: 'DE',
    effectiveYear: data.effectiveYear,
    feeStatus,
    defaultFee,
    recognition: recognitionVerdict(profile),
    routes: routes(profile, ctx),
    visa: visaVerdict(profile),
    languageFloor: languageFloorVerdict(),
  };
}

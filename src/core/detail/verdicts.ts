/**
 * Personal verdicts (plan 44, layer 4): code, never AI.
 *
 * Compares the student's profile with the verified requirements, the country
 * rules and the published deadlines. `meets`/`not_yet` are only used for
 * requirements the student can satisfy; fee status and visa are information
 * (`unknown`). Every verdict carries an i18n key and params so the UI renders
 * it in en/es/vi; `text` stays as the English core fallback.
 */
import type {
  CheckedFact,
  CountryRulesResult,
  Level,
  PersonalVerdict,
  Profile,
  ProfileField,
  ProgrammeDetail,
  Verdict,
} from '../contracts';
import { normalizeText } from '../normalize';

const LEVEL_RANK: Record<Level, number> = {
  A1: 1, A2: 2, B1: 3, B2: 4, C1: 5, C2: 6, native: 6,
};

/**
 * CEFR band a test score certifies. Sources, checked 2026-11-30:
 * IELTS (ielts.org CEFR chart): B1 4.0–5.0, B2 5.5–6.5, C1 7.0–8.0, C2 8.5–9.0.
 * TOEFL iBT 0–120 (ETS score-scale-update 2026): B1 44+, B2 72+, C1 95+, C2 114+.
 * Duolingo (CIOL-validated DET–CEFR alignment, 2024): B1 60–95, B2 100–125, C1 130–150, C2 155–160.
 * PTE Academic (Pearson): B1 43+, B2 59+, C1 76+, C2 85+.
 * Cambridge English Scale: B1 140+, B2 160+, C1 180+, C2 200+.
 */
export function cefrOf(kind: string, score: number): Level | null {
  const test = kind.trim().toUpperCase();
  if (test === 'IELTS') {
    if (score >= 8.5) return 'C2';
    if (score >= 7) return 'C1';
    if (score >= 5.5) return 'B2';
    if (score >= 4) return 'B1';
    return 'A2';
  }
  if (test === 'TOEFL') {
    if (score >= 114) return 'C2';
    if (score >= 95) return 'C1';
    if (score >= 72) return 'B2';
    if (score >= 44) return 'B1';
    return 'A2';
  }
  if (test === 'DUOLINGO') {
    if (score >= 155) return 'C2';
    if (score >= 130) return 'C1';
    if (score >= 100) return 'B2';
    if (score >= 60) return 'B1';
    return 'A2';
  }
  if (test === 'PTE') {
    if (score >= 85) return 'C2';
    if (score >= 76) return 'C1';
    if (score >= 59) return 'B2';
    if (score >= 43) return 'B1';
    return 'A2';
  }
  if (test === 'CAMBRIDGE') {
    if (score >= 200) return 'C2';
    if (score >= 180) return 'C1';
    if (score >= 160) return 'B2';
    if (score >= 140) return 'B1';
    return 'A2';
  }
  return null;
}

/** `needs` is either a real list of questions or absent, never an empty array. */
function needsOf(needs: ProfileField[] | undefined): ProfileField[] | undefined {
  return needs && needs.length > 0 ? needs : undefined;
}

function verdictOf(
  item: PersonalVerdict['item'],
  verdict: Verdict,
  text: string,
  key: string,
  params?: Record<string, string | number>,
  needs?: ProfileField[],
): PersonalVerdict {
  return { item, verdict, text, key, ...(params ? { params } : {}), needs: needsOf(needs) };
}

function requirementFor(
  detail: ProgrammeDetail,
  profile: Profile,
): { diploma: string; text: CheckedFact<string> } | null {
  const wanted = [
    profile.diploma?.name,
    profile.diploma?.kind === 'IB' ? 'IB' : null,
    profile.diploma?.kind === 'A_LEVELS' ? 'A-Level' : null,
    profile.diploma?.kind === 'AP' ? 'AP' : null,
    profile.diploma?.kind === 'US_HSD' ? 'High School' : null,
    profile.diploma?.kind === 'EUROPEAN_BAC' ? 'European Baccalaureate' : null,
    profile.diploma?.kind === 'NATIONAL' ? profile.diploma.country : null,
  ]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map(normalizeText);
  if (wanted.length === 0) return null;
  return (
    detail.requirements.find((entry) => {
      const label = normalizeText(entry.diploma);
      return wanted.some((word) => label.includes(word) || word.includes(label));
    }) ?? null
  );
}

function verifiedText(fact: CheckedFact<string> | undefined): string | null {
  if (!fact || (fact.status !== 'verified' && fact.status !== 'conflicting')) return null;
  return fact.value;
}

/** The lowest IB total the requirement states ("36 points", "at least 34"). */
export function ibThreshold(text: string): number | null {
  const match = /(\d{2})(?:\s*-\s*\d{2})?\s*(?:points|pts)\b/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return value >= 24 && value <= 45 ? value : null;
}

function languageVerdict(
  detail: ProgrammeDetail,
  rules: CountryRulesResult | null,
  profile: Profile,
): PersonalVerdict | null {
  const tests = detail.languageTests.filter(
    (entry) => entry.min.status === 'verified' || entry.min.status === 'conflicting',
  );
  const english = tests.find((entry) => normalizeText(entry.lang).startsWith('en')) ?? tests[0];
  if (english && typeof english.min.value === 'number') {
    const min = english.min.value;
    const has = profile.languageTests ?? [];
    const same = has.find((test) => test.kind === english.kind);
    if (same) {
      return same.score >= min
        ? verdictOf(
            'language',
            'meets',
            `Your ${same.kind} ${same.score} meets the published ${english.kind} ${min} minimum.`,
            'programme.verdictText.language.sameMeets',
            { kind: same.kind, score: same.score, min },
          )
        : verdictOf(
            'language',
            'not_yet',
            `Your ${same.kind} ${same.score} is below the published ${english.kind} ${min} minimum.`,
            'programme.verdictText.language.sameNotYet',
            { kind: same.kind, score: same.score, min },
          );
    }
    const converted = has
      .map((test) => ({ test, cefr: cefrOf(test.kind, test.score) }))
      .filter((entry): entry is { test: (typeof has)[number]; cefr: Level } => entry.cefr !== null);
    const requiredCefr = cefrOf(english.kind, min);
    if (requiredCefr && converted.length > 0) {
      const best = converted.reduce((a, b) => (LEVEL_RANK[a.cefr] >= LEVEL_RANK[b.cefr] ? a : b));
      const params = {
        kind: best.test.kind,
        score: best.test.score,
        cefr: best.cefr,
        reqKind: english.kind,
        min,
        reqCefr: requiredCefr,
      };
      return LEVEL_RANK[best.cefr] >= LEVEL_RANK[requiredCefr]
        ? verdictOf(
            'language',
            'meets',
            `Your ${best.test.kind} ${best.test.score} (${best.cefr}) meets the ${english.kind} ${min} minimum (${requiredCefr}).`,
            'programme.verdictText.language.convertedMeets',
            params,
          )
        : verdictOf(
            'language',
            'not_yet',
            `Your ${best.test.kind} ${best.test.score} (${best.cefr}) is below the ${english.kind} ${min} minimum (${requiredCefr}).`,
            'programme.verdictText.language.convertedNotYet',
            params,
          );
    }
    return verdictOf(
      'language',
      'needs_answer',
      'Add your English test and score.',
      'programme.verdictText.language.needTest',
      undefined,
      ['languageTests'],
    );
  }

  const floor = rules?.languageFloor.value ?? null;
  if (floor && /^[ABC][12]$/.test(floor)) {
    const level = profile.languages.find((entry) => entry.lang === 'en')?.level;
    if (!level) {
      return verdictOf(
        'language',
        'needs_answer',
        'Add your English level.',
        'programme.verdictText.language.needLevel',
        undefined,
        ['languageTests'],
      );
    }
    return LEVEL_RANK[level] >= LEVEL_RANK[floor as Level]
      ? verdictOf(
          'language',
          'meets',
          `Your English ${level} meets the ${floor} national floor.`,
          'programme.verdictText.language.floorMeets',
          { level, floor },
        )
      : verdictOf(
          'language',
          'not_yet',
          `Your English ${level} is below the ${floor} national floor.`,
          'programme.verdictText.language.floorNotYet',
          { level, floor },
        );
  }
  return null;
}

/** One deadline verdict per intake, earliest date per intake. */
function deadlineVerdicts(detail: ProgrammeDetail, now: number): PersonalVerdict[] {
  const earliest = new Map<string, string>();
  for (const entry of detail.deadlines) {
    const date = entry.date;
    if (date.status !== 'verified' && date.status !== 'conflicting') continue;
    if (typeof date.value !== 'string' || Number.isNaN(Date.parse(date.value))) continue;
    const current = earliest.get(entry.intake);
    if (!current || Date.parse(date.value) < Date.parse(current)) {
      earliest.set(entry.intake, date.value);
    }
  }
  return [...earliest.entries()]
    .sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]))
    .map(([intake, date]) => {
      const upcoming = Date.parse(date) > now;
      return upcoming
        ? verdictOf(
            'deadline',
            'meets',
            `${intake} deadline: ${date}.`,
            'programme.verdictText.deadline.upcoming',
            { intake, date },
          )
        : verdictOf(
            'deadline',
            'not_yet',
            `The ${intake} deadline (${date}) has passed.`,
            'programme.verdictText.deadline.passed',
            { intake, date },
          );
    });
}

/**
 * All personal verdicts, in page order. Nothing here reads the network and
 * nothing is cached with the shared detail.
 */
export function computeVerdicts(
  detail: ProgrammeDetail,
  rules: CountryRulesResult | null,
  profile: Profile,
  now: number = Date.now(),
): PersonalVerdict[] {
  const verdicts: PersonalVerdict[] = [];

  if (rules) {
    const recognition = rules.recognition;
    if (recognition.value === 'direct') {
      verdicts.push(
        verdictOf(
          'recognition',
          'meets',
          recognition.reason,
          'programme.verdictText.recognition.direct',
        ),
      );
    } else if (recognition.value === 'subject_restricted') {
      verdicts.push(
        verdictOf(
          'recognition',
          'needs_answer',
          recognition.reason,
          'programme.verdictText.recognition.subjectRestricted',
          undefined,
          recognition.needs ?? ['subjects'],
        ),
      );
    } else if (recognition.value === 'foundation_year') {
      verdicts.push(
        verdictOf(
          'recognition',
          'not_yet',
          recognition.reason,
          'programme.verdictText.recognition.foundationYear',
        ),
      );
    } else if (recognition.value === 'one_year_study') {
      verdicts.push(
        verdictOf(
          'recognition',
          'not_yet',
          recognition.reason,
          'programme.verdictText.recognition.oneYear',
        ),
      );
    } else {
      verdicts.push(
        verdictOf(
          'recognition',
          'needs_answer',
          recognition.reason,
          'programme.verdictText.recognition.unknown',
          undefined,
          recognition.needs ?? (profile.diploma ? [] : ['diploma']),
        ),
      );
    }
  }

  const requirement = requirementFor(detail, profile);
  const requirementText = verifiedText(requirement?.text);
  if (profile.diploma?.kind === 'IB' && requirementText) {
    const threshold = ibThreshold(requirementText);
    const predicted = profile.grades?.ib?.predictedTotal;
    if (threshold !== null) {
      if (predicted === undefined) {
        verdicts.push(
          verdictOf(
            'grades',
            'needs_answer',
            `The programme asks for ${threshold} IB points.`,
            'programme.verdictText.grades.need',
            { points: threshold },
            ['grades'],
          ),
        );
      } else {
        verdicts.push(
          predicted >= threshold
            ? verdictOf(
                'grades',
                'meets',
                `Your predicted ${predicted} points meet the published ${threshold}.`,
                'programme.verdictText.grades.meets',
                { predicted, points: threshold },
              )
            : verdictOf(
                'grades',
                'not_yet',
                `Your predicted ${predicted} points are below the published ${threshold}.`,
                'programme.verdictText.grades.notYet',
                { predicted, points: threshold },
              ),
        );
      }
    }
  }

  const mentionsSubjects = requirementText !== null && /\b(hl|higher level|subject)\b/i.test(requirementText);
  if (mentionsSubjects) {
    const subjects = profile.grades?.ib?.subjects ?? [];
    verdicts.push(
      subjects.length === 0
        ? verdictOf(
            'subjects',
            'needs_answer',
            'Add your IB subjects and levels.',
            'programme.verdictText.subjects.need',
            undefined,
            ['subjects'],
          )
        : verdictOf(
            'subjects',
            'needs_answer',
            'Check the subject list against the published requirement.',
            'programme.verdictText.subjects.check',
            undefined,
            ['subjects'],
          ),
    );
  }

  const language = languageVerdict(detail, rules, profile);
  if (language) verdicts.push(language);

  if (rules) {
    // Fee status is information, not a requirement: never "you meet this".
    const status = rules.feeStatus;
    verdicts.push(
      status.value === 'unknown'
        ? verdictOf(
            'fees',
            'needs_answer',
            status.reason,
            'programme.verdictText.fees.need',
            undefined,
            status.needs ?? ['nationalities'],
          )
        : verdictOf(
            'fees',
            'unknown',
            status.reason,
            `programme.verdictText.fees.info.${status.value}`,
          ),
    );

    // Visa is information too: needing one is not a failed requirement.
    const visa = rules.visa;
    if (visa.value.required === true) {
      const funds = visa.value.fundsProof
        ? `${visa.value.fundsProof.amount} ${visa.value.fundsProof.currency}`
        : null;
      verdicts.push(
        verdictOf(
          'visa',
          'unknown',
          visa.reason,
          funds ? 'programme.verdictText.visa.requiredFunds' : 'programme.verdictText.visa.required',
          funds ? { funds } : undefined,
        ),
      );
    } else if (visa.value.required === false) {
      verdicts.push(
        verdictOf(
          'visa',
          'unknown',
          visa.reason,
          'programme.verdictText.visa.notRequired',
        ),
      );
    } else {
      verdicts.push(
        verdictOf(
          'visa',
          'needs_answer',
          visa.reason,
          'programme.verdictText.visa.need',
          undefined,
          visa.needs ?? ['nationalities'],
        ),
      );
    }
  }

  verdicts.push(...deadlineVerdicts(detail, now));
  return verdicts;
}

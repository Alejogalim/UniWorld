/**
 * Personal verdicts (plan 44, layer 4): code, never AI.
 *
 * Compares the student's profile with the verified requirements, the country
 * rules and the published deadlines. `meets` is only produced from a verified
 * fact or a cited rule; a requirement we could not read becomes `unknown`, and
 * a missing profile answer becomes `needs_answer` with the fields to ask for.
 */
import type {
  CheckedFact,
  CountryRulesResult,
  Level,
  PersonalVerdict,
  Profile,
  ProgrammeDetail,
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

function requirementFor(detail: ProgrammeDetail, profile: Profile): { diploma: string; text: CheckedFact<string> } | null {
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

function languageVerdict(detail: ProgrammeDetail, rules: CountryRulesResult | null, profile: Profile): PersonalVerdict | null {
  const tests = detail.languageTests.filter(
    (entry) => entry.min.status === 'verified' || entry.min.status === 'conflicting',
  );
  const english = tests.find((entry) => normalizeText(entry.lang).startsWith('en')) ?? tests[0];
  if (english && typeof english.min.value === 'number') {
    const has = profile.languageTests ?? [];
    const same = has.find((test) => test.kind === english.kind);
    if (same) {
      return same.score >= english.min.value
        ? { item: 'language', verdict: 'meets', text: `Your ${same.kind} ${same.score} meets the published ${english.kind} ${english.min.value} minimum.` }
        : { item: 'language', verdict: 'not_yet', text: `Your ${same.kind} ${same.score} is below the published ${english.kind} ${english.min.value} minimum.` };
    }
    const converted = has
      .map((test) => ({ test, cefr: cefrOf(test.kind, test.score) }))
      .filter((entry): entry is { test: typeof has[number]; cefr: Level } => entry.cefr !== null);
    const requiredCefr = cefrOf(english.kind, english.min.value);
    if (requiredCefr && converted.length > 0) {
      const best = converted.reduce((a, b) => (LEVEL_RANK[a.cefr] >= LEVEL_RANK[b.cefr] ? a : b));
      return LEVEL_RANK[best.cefr] >= LEVEL_RANK[requiredCefr]
        ? { item: 'language', verdict: 'meets', text: `Your ${best.test.kind} ${best.test.score} (${best.cefr}) meets the ${english.kind} ${english.min.value} minimum (${requiredCefr}).` }
        : { item: 'language', verdict: 'not_yet', text: `Your ${best.test.kind} ${best.test.score} (${best.cefr}) is below the ${english.kind} ${english.min.value} minimum (${requiredCefr}).` };
    }
    return { item: 'language', verdict: 'needs_answer', text: 'Add your English test and score.', needs: ['languageTests'] };
  }

  const floor = rules?.languageFloor.value ?? null;
  if (floor && /^[ABC][12]$/.test(floor)) {
    const level = profile.languages.find((entry) => entry.lang === 'en')?.level;
    if (!level) return { item: 'language', verdict: 'needs_answer', text: 'Add your English level.', needs: ['languageTests'] };
    return LEVEL_RANK[level] >= LEVEL_RANK[floor as Level]
      ? { item: 'language', verdict: 'meets', text: `Your English ${level} meets the ${floor} national floor.` }
      : { item: 'language', verdict: 'not_yet', text: `Your English ${level} is below the ${floor} national floor.` };
  }
  return null;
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
      verdicts.push({ item: 'recognition', verdict: 'meets', text: recognition.reason });
    } else if (recognition.value === 'subject_restricted') {
      verdicts.push({ item: 'recognition', verdict: 'needs_answer', text: recognition.reason, needs: recognition.needs ?? ['subjects'] });
    } else if (recognition.value === 'foundation_year' || recognition.value === 'one_year_study') {
      verdicts.push({ item: 'recognition', verdict: 'not_yet', text: recognition.reason });
    } else {
      verdicts.push({
        item: 'recognition',
        verdict: 'needs_answer',
        text: recognition.reason,
        needs: recognition.needs ?? (profile.diploma ? [] : ['diploma']),
      });
    }
  }

  const requirement = requirementFor(detail, profile);
  const requirementText = verifiedText(requirement?.text);
  if (profile.diploma?.kind === 'IB' && requirementText) {
    const threshold = ibThreshold(requirementText);
    const predicted = profile.grades?.ib?.predictedTotal;
    if (threshold !== null) {
      if (predicted === undefined) {
        verdicts.push({ item: 'grades', verdict: 'needs_answer', text: `The programme asks for ${threshold} IB points.`, needs: ['grades'] });
      } else {
        verdicts.push(
          predicted >= threshold
            ? { item: 'grades', verdict: 'meets', text: `Your predicted ${predicted} points meet the published ${threshold}.` }
            : { item: 'grades', verdict: 'not_yet', text: `Your predicted ${predicted} points are below the published ${threshold}.` },
        );
      }
    }
  }

  const mentionsSubjects = requirementText !== null && /\b(hl|higher level|subject)\b/i.test(requirementText);
  if (mentionsSubjects) {
    const subjects = profile.grades?.ib?.subjects ?? [];
    verdicts.push(
      subjects.length === 0
        ? { item: 'subjects', verdict: 'needs_answer', text: 'Add your IB subjects and levels.', needs: ['subjects'] }
        : { item: 'subjects', verdict: 'needs_answer', text: 'Check the subject list against the published requirement.', needs: ['subjects'] },
    );
  }

  const language = languageVerdict(detail, rules, profile);
  if (language) verdicts.push(language);

  if (rules) {
    const status = rules.feeStatus;
    verdicts.push(
      status.value === 'unknown'
        ? {
            item: 'fees',
            verdict: 'needs_answer',
            text: status.reason,
            needs: status.needs ?? ['nationalities'],
          }
        : { item: 'fees', verdict: 'meets', text: status.reason },
    );

    const visa = rules.visa;
    if (visa.value.required === true) {
      const funds = visa.value.fundsProof
        ? ` Proof of funds: ${visa.value.fundsProof.amount} ${visa.value.fundsProof.currency}.`
        : '';
      verdicts.push({ item: 'visa', verdict: 'not_yet', text: `You will need a student visa.${funds}` });
    } else if (visa.value.required === false) {
      verdicts.push({ item: 'visa', verdict: 'meets', text: visa.reason });
    } else {
      verdicts.push({
        item: 'visa',
        verdict: 'needs_answer',
        text: visa.reason,
        needs: visa.needs ?? ['nationalities'],
      });
    }
  }

  const next = detail.deadlines
    .map((entry) => entry.date)
    .filter((date) => (date.status === 'verified' || date.status === 'conflicting') && Boolean(date.value))
    .map((date) => date.value as string)
    .filter((date) => !Number.isNaN(Date.parse(date)))
    .sort()[0];
  if (next) {
    const upcoming = Date.parse(next) > now;
    verdicts.push(
      upcoming
        ? { item: 'deadline', verdict: 'meets', text: `Next deadline: ${next}.` }
        : { item: 'deadline', verdict: 'not_yet', text: `The published deadline ${next} has passed.` },
    );
  }

  return verdicts;
}

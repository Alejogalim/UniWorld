/**
 * Deterministic scoring and the templated explanation. Every number here comes from the row or
 * from the student's own profile; nothing is invented, and no AI is involved.
 */
import type { Lang, Level, Money, Profile, ProgrammeRow } from '../contracts';
import { levelScore, studentLevel, speaksAtB2 } from '../grounding/languages';
import { normalizeText } from '../normalize';

interface FitScores {
  career: number;
  language: number;
  cost: number | null;
  overall: number;
}

const LEVEL_TEXT: Record<string, string> = {
  A1: 'A1',
  A2: 'A2',
  B1: 'B1',
  B2: 'B2',
  C1: 'C1',
  C2: 'C2',
  native: 'native',
};

function words(value: string | undefined | null): string[] {
  return normalizeText(value ?? '')
    .split(' ')
    .filter(Boolean);
}

/** Share of the wanted words that the programme's own title and fields contain. */
export function careerFit(row: ProgrammeRow, wanted: string[]): number {
  const rowWords = new Set(words([row.title, ...(row.fields ?? [])].join(' ')));
  let best = 0;
  for (const phrase of wanted) {
    const phraseWords = words(phrase);
    if (phraseWords.length === 0) continue;
    const shared = phraseWords.filter((word) => rowWords.has(word)).length;
    best = Math.max(best, shared / phraseWords.length);
  }
  return Math.min(1, best);
}

export function languageFitScore(profile: Profile | null, row: ProgrammeRow): number {
  const languages = row.languages ?? [];
  if (!profile) return languages.length > 0 ? 0.5 : 0.7;
  if (languages.length === 0) return 0.7; // the source published none: do not punish the row
  let best = 0;
  for (const lang of languages) {
    const level = studentLevel(profile, lang);
    if (!level) {
      best = Math.max(best, 0.25);
      continue;
    }
    if (speaksAtB2(level)) return 1;
    best = Math.max(best, level === 'B1' ? 0.6 : level === 'A2' ? 0.35 : 0.2);
  }
  return best;
}

function budgetCap(profile: Profile | null): Money | null {
  const budget = profile?.budget;
  if (!budget || !('maxPerYear' in budget)) return null;
  return budget.maxPerYear;
}

/** Cost fit against the student's stated yearly budget; free is always 1. */
export function costFit(profile: Profile | null, row: ProgrammeRow, free: boolean | null): number | null {
  if (free === true) return 1;
  if (!row.tuition) return null;
  const amount = row.tuition.amount;
  const cap = budgetCap(profile);
  if (cap && cap.currency.toUpperCase() === row.tuition.currency.toUpperCase() && cap.amount > 0) {
    return Math.max(0, Math.min(1, 1 - amount / cap.amount));
  }
  if (free === false) {
    if (amount <= 1500) return 0.85;
    if (amount <= 5000) return 0.65;
    if (amount <= 12000) return 0.45;
    if (amount <= 25000) return 0.3;
    return 0.15;
  }
  return null;
}

function feeFit(free: boolean | null): number {
  if (free === true) return 1;
  if (free === false) return 0.35;
  return 0.45;
}

export function overallOf(fit: Pick<FitScores, 'career' | 'language' | 'cost'>, free: boolean | null): number {
  const cost = fit.cost ?? 0.5;
  const total = fit.career * 0.45 + fit.language * 0.2 + cost * 0.25 + feeFit(free) * 0.1;
  return Math.max(0, Math.min(1, total));
}

// ---------------------------------------------------------------- explanation

const PERIOD: Record<Money['period'], Record<string, string>> = {
  year: { en: 'a year', es: 'al año', vi: 'mỗi năm' },
  semester: { en: 'a semester', es: 'por semestre', vi: 'mỗi học kỳ' },
  month: { en: 'a month', es: 'al mes', vi: 'mỗi tháng' },
  credit: { en: 'per credit', es: 'por crédito', vi: 'mỗi tín chỉ' },
  total: { en: 'in total', es: 'en total', vi: 'tổng cộng' },
};

const COPY: Record<string, {
  taughtAt: (language: string, level: string) => string;
  taught: (language: string) => string;
  free: string;
  tuition: (money: string) => string;
  unpublished: string;
  field: (field: string) => string;
}> = {
  en: {
    taughtAt: (language, level) => `Taught in ${language} (your ${level})`,
    taught: (language) => `Taught in ${language}`,
    free: 'Tuition-free for you',
    tuition: (money) => `Tuition ${money} for you`,
    unpublished: 'Tuition not published',
    field: (field) => `${field} programme`,
  },
  es: {
    taughtAt: (language, level) => `Se imparte en ${language} (tu nivel ${level})`,
    taught: (language) => `Se imparte en ${language}`,
    free: 'Sin matrícula para ti',
    tuition: (money) => `Matrícula ${money} para ti`,
    unpublished: 'Matrícula no publicada',
    field: (field) => `Programa de ${field}`,
  },
  vi: {
    taughtAt: (language, level) => `Giảng dạy bằng ${language} (trình độ ${level} của bạn)`,
    taught: (language) => `Giảng dạy bằng ${language}`,
    free: 'Miễn học phí cho bạn',
    tuition: (money) => `Học phí ${money} cho bạn`,
    unpublished: 'Chưa công bố học phí',
    field: (field) => `Chương trình ${field}`,
  },
};

function locale(profile: Profile | null): string {
  const lang = profile?.uiLang ?? 'en';
  return lang === 'vi' ? 'vi' : lang === 'es' ? 'es' : 'en';
}

function languageLabel(code: Lang, uiLang: string): string {
  try {
    return new Intl.DisplayNames([uiLang], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function formatAmount(money: Money, uiLang: string): string {
  let amount: string;
  try {
    amount = new Intl.NumberFormat(uiLang, {
      style: 'currency',
      currency: money.currency,
      maximumFractionDigits: Number.isInteger(money.amount) ? 0 : 2,
    }).format(money.amount);
  } catch {
    amount = `${money.amount} ${money.currency}`;
  }
  const period = PERIOD[money.period]?.[uiLang] ?? PERIOD[money.period]?.en ?? '';
  return period ? `${amount} ${period}` : amount;
}

/** Honest one-liner from the row and the profile only. */
export function templateWhyFits(
  profile: Profile | null,
  row: ProgrammeRow,
  free: boolean | null,
): string {
  const lang = locale(profile);
  const copy = COPY[lang] ?? COPY.en;
  const parts: string[] = [];

  const field = row.fields?.[0] ?? row.title;
  if (field) parts.push(copy.field(field));

  const languages = row.languages ?? [];
  if (languages.length > 0) {
    // Name the language the student already speaks when the row offers more than one.
    let best = languages[0];
    let bestScore = -1;
    for (const code of languages) {
      const level: Level | null = profile ? studentLevel(profile, code) : null;
      const score = level ? (speaksAtB2(level) ? 100 : levelScore(level)) : 0;
      if (score > bestScore) {
        best = code;
        bestScore = score;
      }
    }
    const language = languageLabel(best, lang);
    const level: Level | null = profile ? studentLevel(profile, best) : null;
    parts.push(
      level
        ? speaksAtB2(level)
          ? copy.taughtAt(language, LEVEL_TEXT[level] ?? level)
          : copy.taught(language)
        : copy.taught(language),
    );
  }

  if (free === true) parts.push(copy.free);
  else if (row.tuition) parts.push(copy.tuition(formatAmount(row.tuition, lang)));
  else parts.push(copy.unpublished);

  return parts.join(' · ');
}

/**
 * Numbers in the AI line must already exist in the row or the profile, or be derived from them:
 * a duration in years from `durationMonths`, a yearly tuition from a semester/month figure, and
 * the rounded form a person actually writes ("about 39,000" for 38,931.82).
 */
function allowedNumbers(profile: Profile | null, row: ProgrammeRow): Set<string> {
  const text = [
    JSON.stringify(row),
    profile?.program ?? '',
    JSON.stringify(profile?.languages ?? []),
    profile?.primaryLang ?? '',
  ].join(' ');
  const numbers = new Set<string>();
  for (const match of text.matchAll(/\d{1,6}(?:[.,]\d+)?/g)) {
    numbers.add(match[0].replace(',', '.'));
    numbers.add(match[0].replace(/[.,]/g, ''));
  }

  const add = (value: number) => {
    if (!Number.isFinite(value) || value <= 0) return;
    numbers.add(String(Math.round(value)));
    numbers.add(String(Math.round(value * 10) / 10));
  };
  if (row.durationMonths) {
    add(row.durationMonths);
    add(row.durationMonths / 12);
  }
  if (row.tuition) {
    add(row.tuition.amount);
    // Same money at another period, so "about 3,000 a year" is accepted for 1,500 a semester.
    if (row.tuition.period === 'semester') add(row.tuition.amount * 2);
    if (row.tuition.period === 'month') add(row.tuition.amount * 12);
    // Rounded speech around a large amount ("about 39,000").
    add(Math.round(row.tuition.amount / 100) * 100);
    add(Math.round(row.tuition.amount / 1000) * 1000);
  }

  const year = new Date().getUTCFullYear();
  for (let y = year - 2; y <= year + 6; y += 1) numbers.add(String(y));
  return numbers;
}

/**
 * Rejects an AI explanation that claims a fact the row does not carry (a number that is not
 * there, or "free" when it is not known to be free). Returns null when it must be replaced.
 */
export function sanitizeWhyFits(
  why: string,
  profile: Profile | null,
  row: ProgrammeRow,
  free: boolean | null,
): string | null {
  const trimmed = why.trim();
  if (trimmed.split(/\s+/).filter(Boolean).length < 3) return null;

  const allowed = allowedNumbers(profile, row);
  for (const match of trimmed.matchAll(/\d{1,6}(?:[.,]\d+)?/g)) {
    const normalized = match[0].replace(',', '.');
    if (!allowed.has(normalized) && !allowed.has(normalized.replace(/[.,]/g, ''))) return null;
  }

  if (/\b(free|tuition[- ]free|no tuition|gratis|sin matr[ií]cula|mi[eễ]n h[oọ]c ph[ií])\b/i.test(trimmed) && free !== true) {
    return null;
  }
  return trimmed;
}

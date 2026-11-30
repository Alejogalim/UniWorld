/**
 * Shared contract between the UI and the core. Types only, no runtime code and no dependencies.
 * Owned by the planner (see .plans/41-master-plan.md "How we execute" and .plans/42-contracts.md):
 * builders never edit this file; ask the planner for changes.
 * Zod schemas for AI responses live in `src/core/schemas.ts` and must match these types.
 * Sections marked "plan 4x" are new types that later waves wire in; the older types they replace
 * are removed in the wave that migrates their consumers.
 */

// ---------- Basics ----------
export type Lang = string; // ISO 639-1, e.g. "en", "es", "vi"
export type UiLang = 'en' | 'es' | 'vi';
export type Level = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2' | 'native';
export type Program = 'IB' | 'AP' | 'US';
export type Provider = 'openrouter' | 'opencode' | 'commandcode';

/** One selectable model for the Settings dropdown. */
export interface AiModel {
  id: string;
  name: string;
}
export type Continent =
  | 'Africa' | 'Asia' | 'Europe' | 'North America' | 'South America' | 'Oceania';

// ---------- Grounded fact (Design §6) ----------
/** Every important fact. `value === null` means "Not found — check official site". */
export interface Fact<T> {
  value: T | null;
  sourceUrl: string | null;
  /** Short exact excerpt (about 5–30 words) from the source text that supports `value`. */
  quote: string | null;
  sourceKind: 'official' | 'third_party';
  checkedAt: string; // ISO date
}

// ---------- Profile ----------
export interface Grades {
  ib?: {
    predictedTotal?: number; // /45
    subjects?: { name: string; level: 'HL' | 'SL'; score: number /* 1–7 */ }[];
  };
  ap?: {
    gpa?: number;
    exams?: { name: string; score: number /* 1–5 */ }[];
  };
  us?: {
    gpaUnweighted?: number; // /4.0
    sat?: number;
    act?: number;
  };
}

export interface Profile {
  name: string;
  primaryLang: Lang;
  uiLang: UiLang;
  languages: { lang: Lang; level: Level }[]; // additional languages
  /** Replaced by `nationalities` in W2.D (migration moves the value over). */
  citizenship?: string; // ISO 3166-1 alpha-2
  residence?: string; // ISO 3166-1 alpha-2
  program: Program;
  grades?: Grades;
  // ----- plan 44: asked once, or inline when a verdict needs them -----
  nationalities?: string[]; // ISO 3166-1 alpha-2, more than one allowed
  /** Full years lived in `residence` (UK/IE fee status depends on it). */
  residenceYears?: number;
  diploma?: Diploma;
  languageTests?: LanguageTest[];
  intakeYear?: number; // first academic year the student wants to start
  /** Already holds or is studying for a degree at the same level (NL/IE fees). */
  priorDegree?: boolean;
  /** Completed years of university study (some recognition rules need one year). */
  universityYearsCompleted?: number;
  budget?: { maxPerYear: Money } | { freeOnly: true };
  // ----- plan 43: what the counselor learned, visible and editable -----
  counselorFacts?: CounselorFacts;
  weights?: CounselorWeights;
}

export type DiplomaKind = 'IB' | 'AP' | 'US_HSD' | 'A_LEVELS' | 'EUROPEAN_BAC' | 'NATIONAL';

export interface Diploma {
  kind: DiplomaKind;
  /** Country that issues it, ISO 3166-1 alpha-2 (for IB: country of the school). */
  country: string;
  /** Local name for NATIONAL diplomas, e.g. "Bachiller", "Abitur", "Baccalauréat". */
  name?: string;
  examYear?: number;
  /** National exit exam when it matters, e.g. { name: "Saber 11", value: 312 }. */
  nationalExam?: { name: string; value: number };
}

export type LanguageTestKind = 'IELTS' | 'TOEFL' | 'DUOLINGO' | 'PTE' | 'CAMBRIDGE' | 'OTHER';

export interface LanguageTest {
  kind: LanguageTestKind;
  lang: Lang; // language the test certifies
  score: number; // overall score on the test's own scale
  name?: string; // for OTHER, e.g. "DELE B2", "TestDaF 4"
  date?: string; // ISO date
}

export type ProfileField =
  | 'nationalities' | 'residence' | 'residenceYears' | 'diploma' | 'subjects' | 'grades'
  | 'languageTests' | 'intakeYear' | 'priorDegree' | 'universityYearsCompleted' | 'budget';

// ---------- Counselor ----------
/** Importance sliders, 1–10 (Design §7.2). */
export interface CounselorWeights {
  passions: number;
  strengths: number;
  goals: number;
  earning: number;
}

/** Career card id: the SQL row id as a string. */
export type CareerIdeaId = string;

// ---------- Counselor v2 (plan 43; wired in W2.C) ----------
export type CounselorArea =
  | 'interests' | 'strengths' | 'values' | 'workStyle' | 'limits'
  | 'timeline' | 'familyPressure' | 'afterSchool';

/** What the counselor learned, stored on the profile so it survives new conversations. */
export interface CounselorFacts {
  facts: Record<CounselorArea, string[]>;
  /** Areas with something concrete; career ideas unlock once the five core areas are covered. */
  covered: CounselorArea[];
  updatedAt: string; // ISO date-time
}

/** Facts about an occupation, from the bundled O*NET + ESCO table only. */
export interface CareerFacts {
  occupation: { onet?: string; esco?: string; label: string };
  tasks: string[];
  entryEducation: string | null;
  outlook: string | null;
  sourceUrl: string;
}

export interface CareerIdea {
  id: CareerIdeaId;
  title: string;
  summary: string;
  whyYou: string; // quotes or paraphrases the student
  kind: 'safe' | 'fit' | 'stretch';
  facts: CareerFacts | null;
  nextSteps: string[]; // small real-world experiments
  fieldOfStudy: string; // English, used by the finder
  degreeKeywords: string[]; // English
  fitBreakdown: Record<string, number>; // 0–100 per slider dimension
  overall: number; // 0–100, weighted by the sliders; cards are ordered by it
  /** Which generation produced the card; the next refinement takes the newest batch. */
  batch: number;
  saved: boolean;
  /** The student's latest reaction to this card, when they gave one. */
  reaction?: CareerReaction | null;
}

export interface CareerReaction {
  careerId: string;
  reaction: 'more_like_this' | 'not_for_me';
  why?: string;
}

// ---------- AI jobs (plan 41 W1.C) ----------
export type AiJob = 'chat' | 'careers' | 'notes' | 'plan' | 'rank' | 'extract' | 'judge';

export interface ModelChoice {
  provider: Provider;
  model: string;
  reasoning: 'off' | 'low' | 'medium' | 'high';
  /** Tried in order when the primary fails (OpenRouter `models` fallback). */
  fallbacks?: string[];
}

// ---------- Checked facts and money (plan 44) ----------
export type FactStatus = 'verified' | 'not_published' | 'conflicting';
export type SourceKind = 'official' | 'portal' | 'national_register' | 'rules';

export interface Money {
  amount: number;
  currency: string; // ISO 4217, as published; never converted silently
  period: 'year' | 'semester' | 'month' | 'credit' | 'total';
}

export interface FactSource {
  url: string;
  /** Exact excerpt from the fetched page text (never model output). */
  quote: string;
  kind: SourceKind;
  checkedAt: string; // ISO date
}

/**
 * verified: `value` + `source`. not_published: `value` null, `officialUrl` to send the student to.
 * conflicting: `value` is the official one when there is one, `candidates` holds every value seen.
 */
export interface CheckedFact<T> {
  status: FactStatus;
  value: T | null;
  source: FactSource | null;
  officialUrl: string | null;
  candidates?: { value: T; source: FactSource }[];
}

// ---------- Sources (plan 41 W1.B, W2.B) ----------
export type SourceId =
  | 'bachelorsportal' | 'daad' | 'cricos' | 'parcoursup' | 'studyinfo' | 'discoveruni' | 'scorecard';

/** One programme as a listing source shows it. Facts here are "Data from <source>", never Verified. */
export interface ProgrammeRow {
  source: SourceId;
  sourceKey: string; // stable id inside the source, e.g. BP study id
  sourceUrl: string;
  title: string;
  degree?: string; // e.g. "B.Sc."
  university: { name: string; rorId?: string; sourceUrl?: string; website?: string };
  countryCode: string;
  city?: string;
  fields: string[]; // the source's own discipline labels
  tuition?: Money & { asShown: string };
  durationMonths?: number;
  languages?: Lang[];
  attendance?: 'on_campus' | 'online' | 'blended';
  pace?: 'full_time' | 'part_time';
  startDates?: string[]; // as shown
  applyDeadlineText?: string; // as shown
  fetchedAt: string; // ISO date-time
}

export interface ProgrammeQuery {
  scope: Scope;
  fieldOfStudy: string[]; // English
  degreeKeywords: string[]; // English
  /** Computed per student from CountryRules, not from a source's label. */
  freeOnly: boolean;
  languages?: Lang[];
}

export interface FetchResult {
  status: number;
  url: string; // after redirects
  text: string;
}

/** Network access for adapters. `http` is plain Rust HTTP; `webview` runs `script` in a hidden page. */
export interface FetchPort {
  http(
    url: string,
    init?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
  ): Promise<FetchResult>;
  /** Resolves to the JSON string the script returns. */
  webview(url: string, script: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<string>;
}

export interface SourceAdapter {
  id: SourceId;
  countries: string[] | 'all';
  /** Credit line shown next to its data. */
  credit: string;
  list(
    query: ProgrammeQuery,
    fetch: FetchPort,
    opts?: { signal?: AbortSignal; onRow?: (row: ProgrammeRow) => void },
  ): Promise<SourceListResult>;
}

export interface SourceListResult {
  rows: ProgrammeRow[];
  /** Total matches the source reports for the query (may exceed `rows.length`). */
  total: number;
  /** True when the source had more matches than were fetched; the UI says so and suggests narrowing. */
  truncated: boolean;
}

// ---------- Country rules (plan 44, W2.D) ----------
export type FeeStatus = 'home' | 'eu' | 'statutory' | 'international' | 'exempt' | 'unknown';
export type RecognitionClass =
  | 'direct' | 'subject_restricted' | 'foundation_year' | 'one_year_study' | 'unknown';

export interface RuleCitation {
  url: string;
  effectiveYear: number;
  note?: string;
}

/** A rule outcome for one student. `needs` lists profile answers that would settle an `unknown`. */
export interface RuleVerdict<T> {
  value: T;
  reason: string;
  citation: RuleCitation | null;
  needs?: ProfileField[];
}

export interface RouteDeadline {
  intake: string; // e.g. "2027-autumn"
  label: string; // e.g. "Studielink: numerus fixus"
  date: string; // ISO date
}

export interface CountryRulesResult {
  country: string;
  effectiveYear: number;
  feeStatus: RuleVerdict<FeeStatus>;
  /** National default fee for that status, when the country sets one (NL statutory, FR, DE states). */
  defaultFee: RuleVerdict<Money | null>;
  recognition: RuleVerdict<RecognitionClass>;
  routes: { name: string; url: string; deadlines: RouteDeadline[] }[];
  /** `required: null` when it can't be decided yet (see `needs`). */
  visa: RuleVerdict<{ required: boolean | null; fundsProof?: Money }>;
  languageFloor: RuleVerdict<string | null>;
}

// ---------- Programme detail v2 (plan 44, W3.B) ----------
export interface ProgrammeDetail {
  key: string; // canonical: official programme URL, else `${source}:${sourceKey}`
  title: string;
  university: { name: string; rorId?: string; website?: string };
  countryCode: string;
  officialUrl: string | null;
  overview: CheckedFact<string>;
  durationMonths: CheckedFact<number>;
  languages: CheckedFact<Lang[]>;
  startDates: CheckedFact<string[]>;
  fees: { status: FeeStatus; fee: CheckedFact<Money> }[];
  deadlines: { intake: string; label: string; date: CheckedFact<string> }[];
  route: CheckedFact<{ name: string; url: string }>;
  requirements: { diploma: DiplomaKind | string; text: CheckedFact<string> }[];
  languageTests: { kind: LanguageTestKind | string; lang: Lang; min: CheckedFact<number> }[];
  scholarships: CheckedFact<string>;
  applyUrl: CheckedFact<string>;
  checkedAt: string;
}

export type Verdict = 'meets' | 'not_yet' | 'needs_answer' | 'unknown';

export interface PersonalVerdict {
  item: 'recognition' | 'subjects' | 'grades' | 'language' | 'fees' | 'visa' | 'deadline';
  verdict: Verdict;
  /** English core sentence; the UI renders `key`/`params` in the student's language. */
  text: string;
  /** i18n key (finder namespace) for the localized sentence. */
  key?: string;
  params?: Record<string, string | number>;
  needs?: ProfileField[];
}

/** Detail page layers, streamed in the order they become ready. */
export type DetailEvent =
  | { type: 'rules'; rules: CountryRulesResult }
  | { type: 'portal'; row: ProgrammeRow }
  | { type: 'stage'; stage: 'finding_pages' | 'reading' | 'extracting' }
  | { type: 'facts'; detail: Partial<ProgrammeDetail> }
  | { type: 'verdicts'; verdicts: PersonalVerdict[] }
  | { type: 'done'; detail: ProgrammeDetail; usage?: { pages: number; searches: number; aiCalls: number; ms: number } }
  | { type: 'error'; message: string };

// ---------- Finder ----------
export type Scope =
  | { kind: 'global' }
  | { kind: 'continent'; continent: Continent }
  | { kind: 'countries'; codes: string[] }; // ISO 3166-1 alpha-2

export interface SearchInput {
  careers: string[];
  /** Degree/programme keywords from the saved careers, when the UI can pass them. */
  degreeKeywords?: string[];
  scope: Scope;
  filters: {
    tuitionFreeOnly: boolean; // default false
    spokenLanguagesOnly: boolean; // default true ("speaks" = B2+ or native)
    includeNeedToLearn: boolean; // default false
  };
}

export type AdmissionFit = 'Reach' | 'Match' | 'Safety' | 'Unknown';

export interface UniResult {
  rorId: string;
  name: string;
  countryCode: string;
  city?: string;
  lat?: number;
  lng?: number;
  program: string;
  /** Official page where the programme name was found (evidence). */
  programUrl?: string;
  /** Exact text that matched the programme keyword on that page. */
  programQuote?: string;
  overview: Fact<string>;
  languages: Fact<string[]>;
  tuition: Fact<string>; // e.g. "Free", "~€12,000/yr", "Free for EU/EEA"
  /** Set when the student would have to learn the language of instruction. */
  needToLearn?: { lang: Lang; usualLevel: Fact<string> };
  fit: {
    career: number; // 0–1
    admission: AdmissionFit;
    language: number; // 0–1
    cost: number | 'depends_on_citizenship'; // 0–1
    overall: number; // 0–1, results are sorted by this
  };
  whyFits: string; // one line naming real profile facts
  sourceCount: number;
}

export interface UniDetail {
  rorId: string;
  program: string;
  overview: Fact<string>;
  languages: Fact<string[]>;
  tuition: Fact<string>;
  scholarships: Fact<string>;
  deadlines: Fact<string>; // full list, as sourced text
  nextDeadline: Fact<string>; // next upcoming, international first-year; goes to the tracker
  exams: Fact<string[]>; // SAT/ACT/IB/AP policy, IELTS/TOEFL, etc.
  requirements: Fact<string>;
  applyUrl: Fact<string>;
  checkedAt: string; // ISO date
}

export type RemovalReason =
  | 'not_in_registry'
  | 'out_of_scope'
  | 'site_unreachable'
  | 'programme_not_found'
  | 'not_bachelor'
  | 'language_not_spoken'
  | 'tuition_not_free'
  | 'ai_answer_rejected'
  | 'over_cap';

/** How many candidates each removal reason cost. Only non-zero entries are sent. */
export type RemovalReasons = Partial<Record<RemovalReason, number>>;

export type FinderEvent =
  | { type: 'progress'; message: string }
  | { type: 'result'; uni: UniResult } // streamed as verified, max 12 per search
  | {
      type: 'done';
      verified: number;
      removed: number;
      reasons?: RemovalReasons;
      /** Model + number of AI calls for a live search (absent, or 0 calls, on a cached path). */
      usage?: { model: string; aiCalls: number };
    }
  | { type: 'error'; message: string };

// ---------- Tracker (owned by A's store, listed here for reference) ----------
export type TrackedStatus =
  | 'considering' | 'preparing' | 'applied' | 'waiting'
  | 'admitted' | 'waitlisted' | 'rejected';

// ---------- The API the UI calls (B implements, A consumes) ----------
export interface CoreApi {
  testConnection(provider: Provider): Promise<{ ok: boolean; error?: string }>;
  /** Models the provider offers; the key is used when it exists but is not required. */
  listModels(provider: Provider): Promise<AiModel[]>;

  counselor: {
    start(): Promise<{ sessionId: number }>;
    /**
     * Sends a student message and resolves to the visible reply only: the core
     * stores that text and applies the reply's hidden `<facts>` block to the
     * profile, so no protocol text ever reaches the UI or the history.
     */
    send(
      sessionId: number,
      text: string,
      onToken?: (token: string) => void,
      opts?: { signal?: AbortSignal },
    ): Promise<string>;
    /**
     * Generates 3–5 career ideas from the session so far. `previous` and
     * `reactions` turn the next batch into a refinement; `onIdea` fires as each
     * card finishes streaming. Cards come ordered by `overall`.
     */
    careers(
      sessionId: number,
      weights: CounselorWeights,
      opts?: {
        previous?: readonly CareerIdea[];
        reactions?: readonly CareerReaction[];
        onIdea?: (idea: CareerIdea) => void;
        signal?: AbortSignal;
      },
    ): Promise<CareerIdea[]>;
  };

  finder: {
    search(
      input: SearchInput,
      onEvent: (e: FinderEvent) => void,
      opts?: { refresh?: boolean; signal?: AbortSignal },
    ): Promise<void>;
    detail(
      rorId: string,
      program: string,
      opts?: { refresh?: boolean; signal?: AbortSignal },
    ): Promise<UniDetail>;
    /** Programme detail page: layers stream through `onEvent` (rules, portal, stages, facts, verdicts) and resolve to the full detail. Click-only. */
    programme(
      row: ProgrammeRow,
      onEvent: (e: DetailEvent) => void,
      opts?: { refresh?: boolean; signal?: AbortSignal },
    ): Promise<ProgrammeDetail>;
  };
}

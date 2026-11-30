import type { AiJob, ModelChoice } from './contracts';

export const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENCODE_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const OPENCODE_MODELS_URL = 'https://opencode.ai/inference/go/v1/models';
export const OPENCODE_MODEL = 'deepseek-v4.1-flash';
export const OPENCODE_USER_AGENT = 'unifinder/1.0';

/** CommandCode GOAT gateway: OpenAI-compatible chat completions with ZDR enforced per request. */
export const COMMANDCODE_BASE_URL = 'https://api.commandcode.ai/provider/v1';
export const COMMANDCODE_MODELS_URL = `${COMMANDCODE_BASE_URL}/models`;
export const COMMANDCODE_MODEL = 'deepseek/deepseek-v4.1-flash';
export const COMMANDCODE_USER_AGENT = 'unifinder/1.0';

/** Chat model (plan 43): fast, reasoning off; DeepSeek is the fallback chain. */
export const CHAT_MODEL = 'anthropic/claude-haiku-5.5';
export const CHAT_FALLBACK_MODEL = 'deepseek/deepseek-v4.1-flash';
/** The counselor's answer budget: three short sentences, capped well below a runaway reply. */
export const CHAT_MAX_TOKENS = 800;
/** A stream that sends nothing for this long is dead; the caller gets an error instead of a hang. */
export const STREAM_IDLE_TIMEOUT_MS = 20_000;

/**
 * Per-job model defaults (plan 43). Chat goes to the fast OpenRouter model with
 * reasoning off and a fallback chain; every JSON job goes to CommandCode when a
 * key exists (see `resolveJobChoice`) and to OpenRouter with the same model when
 * it does not. GLM-5.3 Flash is never a chat model: its thinking is mandatory.
 */
export const JOB_MODELS: Record<AiJob, ModelChoice> = {
  chat: {
    provider: 'openrouter',
    model: CHAT_MODEL,
    reasoning: 'off',
    fallbacks: [CHAT_FALLBACK_MODEL],
  },
  careers: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'low' },
  notes: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  plan: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'low' },
  rank: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  extract: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  judge: { provider: 'openrouter', model: CHAT_MODEL, reasoning: 'off' },
};

/**
 * Countries whose Finder coverage has been tested end-to-end with the
 * OpenCode official-page path. See `docs/supported-countries.md`.
 */
export const SUPPORTED_COUNTRIES = ['US', 'CN', 'VN', 'DE', 'SE', 'ES', 'CO'] as const;
export type SupportedCountry = (typeof SUPPORTED_COUNTRIES)[number];

/** Design §14: up to 12 results per search. */
export const MAX_RESULTS = 12;
/** Design §14: detail cache lives for 30 days. */
export const DETAIL_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Search results older than this are re-verified with a live search (plan 41). */
export const SEARCH_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Below this, show "Couldn't verify enough results, try a narrower scope." */
export const MIN_VERIFIED_RESULTS = 3;

/** Grounding thresholds. */
export const ROR_FUZZY_THRESHOLD = 0.78;
export const ROR_FUZZY_MARGIN = 0.04;

export const QUOTE_MIN_WORDS = 3;
export const QUOTE_MAX_WORDS = 40;

/** Web search budget (characters of Exa highlights per query). */
export const SEARCH_MAX_RESULTS_PER_QUERY = 8;
export const SEARCH_MAX_CHARACTERS = 4000;
export const SEARCH_MAX_TOTAL_RESULTS = 24;
/** Extraction receives at most this much text to keep prompts affordable. */
export const EXTRACT_MAX_CHARS_PER_HIT = 6000;
export const EXTRACT_MAX_TOTAL_CHARS = 60_000;
export const EXTRACT_MAX_CANDIDATES = 40;
export const MAX_SEARCH_QUERIES = 3;

/** JSON call token budgets (doubled on retry by `nextTokenBudget`). */
export const SUGGEST_MAX_TOKENS = 2000;
export const EXTRACT_MAX_TOKENS = 4000;
export const DETAIL_MAX_TOKENS = 4000;
export const RANK_MAX_TOKENS = 3000;
export const KEYWORD_MAX_TOKENS = 800;
export const QUERY_PLAN_MAX_TOKENS = 900;

/** Fetch/caching budgets. */
export const PAGE_FETCH_TIMEOUT_MS = 8_000;
export const UNIVERSITY_FETCH_TIMEOUT_MS = 25_000;
export const SEARCH_TIMEOUT_MS = 90_000;
export const PAGE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Stop the OpenCode path once this many universities are verified. */
export const SEARCH_TARGET_RESULTS = 8;

/** Ranking weights (Design §13: final tuning is ours). */
export const RANK_WEIGHTS = {
  career: 0.35,
  language: 0.25,
  cost: 0.2,
  admission: 0.2,
} as const;

/** Career synthesis slider dimensions. Design §7.2. */
export const CAREER_DIMENSIONS = ['passions', 'strengths', 'goals', 'earning'] as const;
export const CAREER_MIN = 3;
export const CAREER_MAX = 5;

/** After this many student messages the UI offers "Show my career ideas". */
export const CAREER_IDEAS_MIN_STUDENT_MESSAGES = 8;

export const OFFICIAL_SOURCE_KINDS = ['official', 'third_party'] as const;

/**
 * Running counselor notes (plan 30): how many recent messages the note-taker
 * reads. The note-taker must see corrections ("actually I prefer X"), and the
 * chat-history window is 40 messages, so 20 keeps half of it.
 */
export const NOTES_RECENT_MESSAGES = 20;
export const NOTES_MAX_TOKENS = 400;

/** A detail load may spend at most this many provider calls (searches + extraction). */
export const DETAIL_MAX_AI_CALLS = 16;

/** Detail page budgets (plan 39). Finder extraction keeps EXTRACT_MAX_*. */
export const DETAIL_SEARCH_MAX_RESULTS = 12;
export const DETAIL_MAX_HITS = 16;
export const DETAIL_MAX_CHARS_PER_HIT = 9000;
export const DETAIL_MAX_TOTAL_CHARS = 72_000;
/** How many official-domain hits get their full page fetched, and the overall time box. */
export const DETAIL_ENRICH_PAGES = 4;
export const DETAIL_ENRICH_TIMEOUT_MS = 15_000;
/** A detail with fewer found facts than this is only trusted from cache for a day. */
export const DETAIL_SPARSE_MIN_FACTS = 3;
export const DETAIL_SPARSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

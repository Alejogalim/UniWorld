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

/**
 * Chat model on OpenRouter (plan 43). CommandCode is the chat path whenever its
 * key is configured; this is the model the chat uses when only an OpenRouter key
 * exists.
 */
export const CHAT_MODEL = 'anthropic/claude-haiku-5.5';
export const CHAT_FALLBACK_MODEL = 'deepseek/deepseek-v4.1-flash';
/**
 * Counselor chat and judge on CommandCode (plan W4.1, bake-off 2026-12-01).
 * Every listed chat model that can run with reasoning off and a ZDR upstream was
 * measured on 12 personas; this is the winner. Reasoning must be off: a model
 * whose thinking cannot be turned off never sits on the chat path.
 * Reported in `eval-reports/w4-1-counselor-bakeoff.md`.
 */
export const COMMANDCODE_CHAT_MODEL = 'deepseek/deepseek-v4-flash-vision-exp';
/** Fallback chain when the chat model fails: next-best from the same bake-off. */
export const COMMANDCODE_CHAT_FALLBACKS = ['deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4.1-flash'];
/** One fixed judge for every eval candidate and the app's judge job. */
export const COMMANDCODE_JUDGE_MODEL = 'claude-haiku-5-5';
/** The counselor's answer budget: three short sentences, capped well below a runaway reply. */
export const CHAT_MAX_TOKENS = 800;
/** A stream that sends nothing for this long is dead; the caller gets an error instead of a hang. */
export const STREAM_IDLE_TIMEOUT_MS = 20_000;

/**
 * Per-job model defaults (plan 43, W4.1). Chat and the judge run on CommandCode
 * with the bake-off winner and a fallback chain; every JSON job goes to
 * CommandCode with `COMMANDCODE_MODEL`. When no CommandCode key exists (see
 * `resolveJobChoice`), chat falls back to OpenRouter with `CHAT_MODEL`. GLM-5.3
 * Flash is never a chat model: its thinking is mandatory.
 */
export const JOB_MODELS: Record<AiJob, ModelChoice> = {
  chat: {
    provider: 'commandcode',
    model: COMMANDCODE_CHAT_MODEL,
    reasoning: 'off',
    fallbacks: COMMANDCODE_CHAT_FALLBACKS,
  },
  careers: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'low' },
  notes: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  plan: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'low' },
  rank: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  extract: { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' },
  judge: { provider: 'commandcode', model: COMMANDCODE_JUDGE_MODEL, reasoning: 'off' },
};

/**
 * Countries whose Finder coverage has been tested end-to-end with the
 * OpenCode official-page path. See `docs/supported-countries.md`.
 */
export const SUPPORTED_COUNTRIES = ['US', 'CN', 'VN', 'DE', 'SE', 'ES', 'CO'] as const;
export type SupportedCountry = (typeof SUPPORTED_COUNTRIES)[number];

/** Grounding thresholds. */
export const ROR_FUZZY_THRESHOLD = 0.78;
export const ROR_FUZZY_MARGIN = 0.04;

export const QUOTE_MIN_WORDS = 3;
export const QUOTE_MAX_WORDS = 40;

/** Web search budget (characters of Exa highlights per query). */
export const SEARCH_MAX_RESULTS_PER_QUERY = 8;
export const SEARCH_MAX_CHARACTERS = 4000;

/** JSON call token budgets (doubled on retry by `nextTokenBudget`). */
export const RANK_MAX_TOKENS = 3000;

/** Fetch/caching budgets. */
export const PAGE_FETCH_TIMEOUT_MS = 8_000;
export const PAGE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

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

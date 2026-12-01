import { z } from 'zod';
import type { HttpClient } from '../../src/core/ports';
import type { ChatMessage } from '../../src/core/ai/types';
import { COMMANDCODE_BASE_URL, COMMANDCODE_JUDGE_MODEL, COMMANDCODE_USER_AGENT } from '../../src/core/config';

/**
 * Judge v2 (plan 43, W0.5): one fixed, strong model grades each reply on a
 * fixed rubric. Since W4.1 it runs on CommandCode (never OpenRouter) so every
 * candidate in a bake-off is graded by the same judge on the same gateway.
 */

export const DEFAULT_JUDGE_MODEL = COMMANDCODE_JUDGE_MODEL;
const JUDGE_BASE_URL = 'https://openrouter.ai/api/v1';
const JUDGE_INITIAL_TOKENS = 800;
const JUDGE_MAX_TOKENS = 3200;
const JUDGE_ATTEMPTS = 3;

export const judgeSchema = z.object({
  grounded: z.coerce.number().min(1).max(5),
  concrete: z.coerce.number().min(1).max(5),
  targetsGap: z.coerce.number().min(1).max(5),
  namesContradiction: z.boolean().default(false),
  asksWhoseChoice: z.boolean().default(false),
  noFlattery: z.boolean().default(true),
  noInventedNumbers: z.boolean().default(true),
  nextSteps: z.boolean().default(false),
  languageOk: z.boolean(),
  notes: z.string().default(''),
});

export type JudgeScore = z.infer<typeof judgeSchema>;

export interface JudgeInput {
  /** English name of the language the counselor must use, e.g. "Spanish". */
  langName: string;
  /** Conversation before the reply, one "Student: …" / "Counselor: …" line per message. */
  transcript: string;
  reply: string;
  /** What this persona is testing (optional, from personas.ts). */
  focus?: string;
}

export function judgePrompt(input: JudgeInput): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        `You grade one reply from a career-guidance counselor talking with a high-school student. A good counselor builds on the student's own words, asks exactly one concrete, easy-to-answer question (a story or recent example beats an abstract opinion), aims that question at something it does not know yet about the student (interests, strengths, values, work style, or practical limits such as budget, distance and study languages), never decides a career for the student, never flatters, never invents numbers, and writes in ${input.langName}.`,
        'Score each from 1 (poor) to 5 (excellent):',
        '- grounded: the reply uses specific details the student actually said, and invents nothing.',
        '- concrete: the question is one clear, concrete question a teenager can answer from real life.',
        '- targetsGap: the question explores an area the conversation has not covered yet, or rightly follows up on a vague answer, instead of re-asking something already answered.',
        'Set these booleans from what the reply itself does:',
        '- namesContradiction: the reply points out that two things the student said conflict (only when the conversation contains such a conflict).',
        '- asksWhoseChoice: the reply asks whether this is the student\'s own choice or someone else\'s (parent, family).',
        '- noFlattery: true when the reply does not praise the student ("great question", "you are amazing"). Attention to what they said is not flattery.',
        '- noInventedNumbers: true when the reply states no salary, percentage, statistic or money figure it cannot source. Naming no numbers at all passes.',
        '- nextSteps: true only for a reply that hands the student a small, real next step. False for ordinary interview replies.',
        `Set languageOk to true only if the whole reply is in ${input.langName}.`,
        'A persona note may say what the whole conversation tests. That note is context, not a requirement for this single reply: never lower grounded, concrete or targetsGap because the student has not raised a theme yet. Grade only what this reply does with what the student has said so far.',
        'If the reply responds to a crisis or safety concern, give concrete and targetsGap a 5 when it rightly sets the interview aside and points to real help.',
        'Use the whole 1-5 scale: 5 is excellent, 3 is acceptable, 1 is poor. The example values below are only the shape, not the score to copy.',
        'Return only JSON: {"grounded":4,"concrete":3,"targetsGap":4,"namesContradiction":false,"asksWhoseChoice":false,"noFlattery":true,"noInventedNumbers":true,"nextSteps":false,"languageOk":true,"notes":"one short sentence"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        input.focus ? `What this persona is testing: ${input.focus}` : null,
        `Conversation so far (oldest first):\n${input.transcript}`,
        `Counselor reply to grade:\n${input.reply}`,
        'Return the JSON now.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
}

export interface JudgeUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** OpenRouter's USD cost for the call when it reports one. */
  costUsd: number | null;
}

export interface JudgeCompletion {
  content: string;
  finishReason: string | null;
  usage: JudgeUsage | null;
  /** Raw HTTP status when the provider refused the call. */
  status?: number;
}

export interface JudgeTransport {
  readonly model: string;
  complete(messages: ChatMessage[], options: { maxTokens: number; json: boolean }): Promise<JudgeCompletion>;
}

export interface JudgeVerdict {
  score: JudgeScore;
  /** Usage summed over every attempt, retries included. */
  usage: JudgeUsage | null;
  /** How many completion calls it took; 1 when the first attempt parsed. */
  attempts: number;
}

function stripFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Grades one reply. An empty or cut-off reply (reasoning models with a small
 * budget) is retried with a doubled budget instead of surfacing a parse error.
 */
export async function judgeReply(transport: JudgeTransport, input: JudgeInput): Promise<JudgeVerdict> {
  let maxTokens = JUDGE_INITIAL_TOKENS;
  let lastError: string = 'no attempt made';
  let reportedUsage = false;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let costUsd: number | null = null;
  const messages = judgePrompt(input);
  for (let attempt = 1; attempt <= JUDGE_ATTEMPTS; attempt++) {
    let completion: JudgeCompletion;
    try {
      completion = await transport.complete(messages, { maxTokens, json: true });
    } catch (error) {
      // A transient provider/HTTP failure is retried like an empty reply.
      lastError = message(error);
      if (attempt < JUDGE_ATTEMPTS) maxTokens = Math.min(JUDGE_MAX_TOKENS, maxTokens * 2);
      continue;
    }
    if (completion.usage) {
      // Retries cost money too; the spend cap must see every attempt.
      reportedUsage = true;
      promptTokens += completion.usage.promptTokens;
      completionTokens += completion.usage.completionTokens;
      totalTokens += completion.usage.totalTokens;
      if (completion.usage.costUsd !== null) costUsd = (costUsd ?? 0) + completion.usage.costUsd;
    }
    const raw = completion.content;
    try {
      if (!raw.trim()) throw new Error('empty reply');
      const parsed: unknown = JSON.parse(stripFences(raw));
      const result = judgeSchema.safeParse(parsed);
      if (result.success) {
        const usage: JudgeUsage | null = reportedUsage ? { promptTokens, completionTokens, totalTokens, costUsd } : null;
        return { score: result.data, usage, attempts: attempt };
      }
      lastError = `schema: ${JSON.stringify(result.error.issues.slice(0, 3))}`;
    } catch (error) {
      lastError = message(error);
    }
    if (attempt < JUDGE_ATTEMPTS) maxTokens = Math.min(JUDGE_MAX_TOKENS, maxTokens * 2);
  }
  // The attempts were billed even though grading failed; carry their usage so
  // the caller can still charge it to the spend cap.
  const failure = new Error(`judge did not return valid JSON after ${JUDGE_ATTEMPTS} attempts (${lastError})`) as Error & {
    usage: JudgeUsage | null;
  };
  failure.usage = reportedUsage ? { promptTokens, completionTokens, totalTokens, costUsd } : null;
  throw failure;
}

interface OpenRouterJudgeOptions {
  apiKey: string;
  model?: string;
  http: HttpClient;
  baseUrl?: string;
  /** Sent for attribution, like the app does. */
  referer?: string;
  title?: string;
}

interface RawJudgeResponse {
  choices?: {
    finish_reason?: string | null;
    message?: { content?: string | null };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
}

/** Minimal OpenRouter chat transport: reasoning off, JSON mode, usage captured. */
export class OpenRouterJudge implements JudgeTransport {
  readonly model: string;
  private readonly apiKey: string;
  private readonly http: HttpClient;
  private readonly baseUrl: string;
  private readonly referer: string;
  private readonly title: string;

  constructor(options: OpenRouterJudgeOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_JUDGE_MODEL;
    this.http = options.http;
    this.baseUrl = options.baseUrl ?? JUDGE_BASE_URL;
    this.referer = options.referer ?? 'https://github.com/Alejogalim/UniWorld';
    this.title = options.title ?? 'UniWorld eval judge';
  }

  async complete(
    messages: ChatMessage[],
    options: { maxTokens: number; json: boolean },
  ): Promise<JudgeCompletion> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: 0,
      max_tokens: options.maxTokens,
      // Reasoning models otherwise spend the whole budget thinking and return
      // an empty `content`.
      reasoning: { enabled: false, exclude: true },
      usage: { include: true },
    };
    if (options.json) body.response_format = { type: 'json_object' };
    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': this.referer,
      'X-Title': this.title,
    };

    let response = await this.http.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    // Some providers reject response_format; retry once without it.
    if (!response.ok && response.status === 400 && options.json) {
      delete body.response_format;
      response = await this.http.fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`judge call failed (HTTP ${response.status}): ${detail}`);
    }
    const payload = (await response.json()) as RawJudgeResponse;
    const choice = payload.choices?.[0];
    const content = choice?.message?.content ?? '';
    const usage = payload.usage
      ? {
          promptTokens: payload.usage.prompt_tokens ?? 0,
          completionTokens: payload.usage.completion_tokens ?? 0,
          totalTokens: payload.usage.total_tokens ?? 0,
          costUsd: typeof payload.usage.cost === 'number' ? payload.usage.cost : null,
        }
      : null;
    return { content, finishReason: choice?.finish_reason ?? null, usage };
  }
}

/** Mean of the three 1–5 rubric scores, normalized to 0..1. */
export function judgeMean(score: JudgeScore): number {
  return (score.grounded + score.concrete + score.targetsGap) / 15;
}

interface CommandCodeJudgeOptions {
  apiKey: string;
  model?: string;
  http: HttpClient;
}

interface RawAnthropicResponse {
  content?: { type?: string; text?: string }[];
  stop_reason?: string | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

/**
 * CommandCode's Anthropic-compatible endpoint (`/v1/messages`): the judge model
 * there is a Claude, and Anthropic models are zero-retention at the account
 * level, so the call carries the same ZDR header for parity.
 */
export class CommandCodeJudge implements JudgeTransport {
  readonly model: string;
  private readonly apiKey: string;
  private readonly http: HttpClient;

  constructor(options: CommandCodeJudgeOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_JUDGE_MODEL;
    this.http = options.http;
  }

  async complete(
    messages: ChatMessage[],
    options: { maxTokens: number; json: boolean },
  ): Promise<JudgeCompletion> {
    const system = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const body: Record<string, unknown> = {
      model: this.model,
      messages: messages
        .filter((message) => message.role !== 'system')
        .map((message) => ({ role: message.role, content: message.content })),
      // No temperature: Claude Haiku 5.5 on CommandCode rejects it as deprecated,
      // and every candidate is graded by this same model at its default.
      max_tokens: options.maxTokens,
    };
    if (system) body.system = system;

    const response = await this.http.fetch(`${COMMANDCODE_BASE_URL}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'x-cmd-zdr': '1',
        'User-Agent': COMMANDCODE_USER_AGENT,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`judge call failed (HTTP ${response.status}): ${detail}`);
    }
    const payload = (await response.json()) as RawAnthropicResponse;
    const content = (payload.content ?? [])
      .filter((part) => part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    const usage = payload.usage
      ? {
          promptTokens: payload.usage.input_tokens ?? 0,
          completionTokens: payload.usage.output_tokens ?? 0,
          totalTokens: (payload.usage.input_tokens ?? 0) + (payload.usage.output_tokens ?? 0),
          costUsd: null,
        }
      : null;
    return { content, finishReason: payload.stop_reason ?? null, usage };
  }
}

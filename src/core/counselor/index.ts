import type {
  AiJob,
  CareerIdea,
  CareerReaction,
  CounselorArea,
  CounselorWeights,
  Profile,
  Provider,
} from '../contracts';
import { onAiConfigChanged } from '../ai/configEvents';
import { jsonSchemaFor } from '../ai/json';
import { counselorProvider, createJobClient, type JobClient } from '../ai/index';
import {
  careersPrompt,
  counselorContextMessage,
  counselorSystemPrompt,
  type AskedAreas,
} from '../ai/prompts';
import { ProviderError, looksTruncated } from '../ai/transport';
import type { ChatMessage } from '../ai/types';
import { CAREER_MAX, CAREER_MIN, CHAT_MAX_TOKENS } from '../config';
import type { CoreDeps, CounselorPersistence } from '../ports';
import { careerIdeaSchema, careerIdeasSchema, careerIdeasWireSchema } from '../schemas';
import { CareerStream } from './careerStream';
import { careerFactsForTitle, sortByOverall, toCareerIdea } from './careers';
import {
  type AreaFacts,
  coverageComplete,
  factsFromProfile,
  mergeAreaFacts,
  missingAreas,
  parseFactsBlock,
  storableReply,
  toCounselorFacts,
  visibleCounselorReply,
} from './facts';
import { buildTranscript, toChatHistory } from './transcript';

const MAX_HISTORY = 40;
/** On the retry only: a slightly larger budget so a cut-off answer can finish. */
const CHAT_RETRY_MAX_TOKENS = CHAT_MAX_TOKENS * 2;
const CAREERS_MAX_TOKENS = 2400;
const CAREERS_RETRY_MAX_TOKENS = 4000;

export const NO_REPLY_MESSAGE = 'The counselor did not answer. Try again.';
/** The coverage gate (plan 43): ideas unlock once every checklist area has something concrete. */
export const COUNSELOR_NOT_READY =
  'The counselor still has gaps to cover. Keep talking for a little longer.';

/** The last `max` stored turns, minus any leading assistant turns, so the model's history starts with the student. */
export function recentTurns<T extends { role: string }>(messages: T[], max = MAX_HISTORY): T[] {
  const recent = messages.slice(-max);
  let start = 0;
  while (start < recent.length && recent[start]!.role === 'assistant') start++;
  return recent.slice(start);
}

/** Statuses that mean the provider cannot honour the structured-output format: retry simpler once. */
function formatRejected(error: unknown): boolean {
  return (
    error instanceof ProviderError &&
    (error.status === 400 || error.status === 404 || error.status === 422)
  );
}

export interface CareersOptions {
  previous?: readonly CareerIdea[];
  reactions?: readonly CareerReaction[];
  onIdea?: (idea: CareerIdea) => void;
  signal?: AbortSignal;
}

export class Counselor {
  /**
   * Provider/model/key per session and job, kept in memory (plan 43): the
   * second turn does not re-read the keychain or settings before sending.
   * Emptied on any AI settings or key change (see `ai/configEvents`), because a
   * client built from the old provider, model or key never becomes valid again.
   */
  private readonly jobClients = new Map<string, Promise<JobClient>>();
  /** Areas each session's questions were about, oldest first (plan 43: never ask twice). */
  private readonly askedAreasBySession = new Map<number, CounselorArea[]>();

  constructor(
    private readonly deps: CoreDeps,
    private readonly store: CounselorPersistence,
  ) {
    onAiConfigChanged(() => this.resetJobClients());
  }

  /** Drops every cached client; the next job resolves provider, model and key again. */
  private resetJobClients(): void {
    this.jobClients.clear();
  }

  private jobClient(sessionId: number, job: AiJob, preferred: Provider | null): Promise<JobClient> {
    const key = `${sessionId}:${job}:${preferred ?? ''}`;
    const cached = this.jobClients.get(key);
    if (cached) return cached;
    const pending = createJobClient(this.deps, job, preferred, sessionId);
    this.jobClients.set(key, pending);
    // A failed lookup (no key) must not stick: the next turn may have one.
    pending.catch(() => this.jobClients.delete(key));
    return pending;
  }

  async start(weights?: CounselorWeights | null): Promise<{ sessionId: number }> {
    const provider: Provider = await counselorProvider(this.deps);
    const sessionId = await this.store.createSession(provider, weights ?? null);
    return { sessionId };
  }

  private async profile(): Promise<Profile> {
    const profile = await this.deps.profile.get();
    if (!profile) throw new Error('Complete onboarding before talking to the counselor.');
    return profile;
  }

  /**
   * One streamed call per turn (plan 43): the visible reply, then a hidden
   * `<facts>` block that updates the profile in the same request. Gaps are
   * computed in code from those facts; there is no second note-taking call.
   */
  async send(
    sessionId: number,
    text: string,
    onToken?: (token: string) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<string> {
    const [session, profile] = await Promise.all([this.store.getSession(sessionId), this.profile()]);
    if (!session) throw new Error(`Unknown counselor session: ${sessionId}`);

    await this.store.addMessage(sessionId, { role: 'user', content: text });
    const stored = await this.store.listMessages(sessionId);
    // Older turns go as plain answers (legacy intake frames and facts stripped).
    const turns = recentTurns(stored);
    const facts = factsFromProfile(profile.counselorFacts);
    // Stable prefix, then the history, then one short hidden context message:
    // the prefix is identical every turn, so providers can cache it.
    const messages: ChatMessage[] = [
      { role: 'system', content: counselorSystemPrompt(profile) },
      ...toChatHistory(turns),
      counselorContextMessage(profile, facts, this.askedState(sessionId, facts)),
    ];

    const { client, choice } = await this.jobClient(sessionId, 'chat', session.provider);
    let finishReason: string | null = null;
    const call = (maxTokens: number, stream: boolean) =>
      client.stream(messages, {
        model: choice.model,
        models: choice.fallbacks,
        reasoning: choice.reasoning,
        sessionId,
        cacheSystem: true,
        temperature: 0.5,
        maxTokens,
        signal: opts.signal,
        onFinish: (finish) => {
          finishReason = finish.finishReason;
        },
        ...(stream && onToken ? { onToken } : {}),
      });

    // Reasoning sometimes eats the budget and leaves an empty or cut-off reply.
    // Retry once with more room, never streaming the retry (the first text is on screen).
    let raw = await call(CHAT_MAX_TOKENS, true);
    if (looksTruncated(visibleCounselorReply(raw), finishReason)) {
      opts.signal?.throwIfAborted();
      finishReason = null;
      raw = await call(CHAT_RETRY_MAX_TOKENS, false);
    }
    const visible = storableReply(raw);
    if (!visible || finishReason === 'length') throw new Error(NO_REPLY_MESSAGE);

    // The hidden block updates the profile the student can see. Malformed JSON
    // keeps the previous facts instead of wiping them.
    await this.applyFacts(sessionId, profile, facts, raw);
    await this.store.addMessage(sessionId, { role: 'assistant', content: visible });
    return visible;
  }

  /** What the last few turns asked about, and which areas to let go (asked twice, still empty). */
  private askedState(sessionId: number, facts: AreaFacts): AskedAreas {
    const list = this.askedAreasBySession.get(sessionId) ?? [];
    const counts = new Map<CounselorArea, number>();
    for (const area of list) counts.set(area, (counts.get(area) ?? 0) + 1);
    const recent = [...new Set(list.slice(-4))];
    const exhausted = [...counts.entries()]
      .filter(([area, count]) => count >= 2 && facts[area].length === 0)
      .map(([area]) => area);
    return { recent, exhausted };
  }

  /** Merges this turn's facts into the profile; a failed write never fails the reply. */
  private async applyFacts(
    sessionId: number,
    profile: Profile,
    previous: AreaFacts,
    raw: string,
  ): Promise<void> {
    const parsed = parseFactsBlock(raw);
    if (parsed && parsed.asked.length > 0) {
      this.askedAreasBySession.set(
        sessionId,
        [...(this.askedAreasBySession.get(sessionId) ?? []), ...parsed.asked].slice(-24),
      );
    }
    if (!parsed?.ok || Object.keys(parsed.reported).length === 0) return;
    const save = this.deps.profile.save?.bind(this.deps.profile);
    if (!save) return;
    try {
      const merged = mergeAreaFacts(previous, parsed.reported);
      await save({ ...profile, counselorFacts: toCounselorFacts(merged) });
    } catch (error) {
      this.deps.logger?.warn?.(
        `Counselor facts were not saved: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Career ideas v2 (plan 43): 3–5 cards streamed one by one, weighted by the
   * student's sliders, refined by their reactions to the previous batch.
   */
  async careers(
    sessionId: number,
    weights: CounselorWeights,
    opts: CareersOptions = {},
  ): Promise<CareerIdea[]> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error(`Unknown counselor session: ${sessionId}`);
    const profile = await this.profile();
    const facts = factsFromProfile(profile.counselorFacts);
    if (!coverageComplete(facts)) {
      const open = missingAreas(facts);
      throw new Error(`${COUNSELOR_NOT_READY} Still open: ${open.join(', ')}.`);
    }
    await this.store.setWeights(sessionId, weights);

    const messages = await this.store.listMessages(sessionId);
    const transcript = buildTranscript(messages);
    const stored = await this.store.listCareerIdeas(sessionId);
    const latestBatch = stored.reduce((max, idea) => Math.max(max, idea.batch), 0);
    const previous = opts.previous ?? stored.filter((idea) => idea.batch === latestBatch);
    const reactions = opts.reactions ?? (await this.store.listCareerReactions(sessionId));
    const batch = latestBatch + 1;

    const { client, choice } = await this.jobClient(sessionId, 'careers', session.provider);
    const prompt = careersPrompt(
      profile,
      transcript,
      weights,
      facts,
      previous.slice(-CAREER_MAX),
      reactions,
    );

    const cards: CareerIdea[] = [];
    const titles = new Set<string>();
    let saving: Promise<void> = Promise.resolve();
    const accept = (raw: unknown) => {
      const parsed = careerIdeaSchema.safeParse(raw);
      if (!parsed.success) return;
      const idea = toCareerIdea(parsed.data, weights, batch);
      const key = idea.title.toLowerCase();
      if (titles.has(key)) return;
      titles.add(key);
      saving = saving.then(async () => {
        const [card] = await this.store.saveCareerIdeas(sessionId, [
          { ...idea, facts: await careerFactsForTitle(idea.title, profile.uiLang) },
        ]);
        if (!card) return;
        cards.push(card);
        opts.onIdea?.(card);
      });
    };

    const stream = new CareerStream();
    const jsonSchema = jsonSchemaFor(careerIdeasWireSchema, 'career_ideas') ?? undefined;
    let streamError: unknown = null;
    try {
      await client.stream(prompt, {
        model: choice.model,
        reasoning: choice.reasoning,
        sessionId,
        json: true,
        jsonSchema,
        temperature: 0.4,
        maxTokens: CAREERS_MAX_TOKENS,
        signal: opts.signal,
        onToken: (token) => {
          for (const object of stream.push(token)) accept(object);
        },
      });
      for (const object of stream.finish()) accept(object);
    } catch (error) {
      streamError = error;
    }
    await saving;

    // A provider that rejects json_schema gets one simpler streaming attempt,
    // then a plain JSON call; only a totally empty batch is an error.
    if (formatRejected(streamError) && cards.length === 0) {
      try {
        await client.stream(prompt, {
          model: choice.model,
          reasoning: choice.reasoning,
          sessionId,
          json: true,
          temperature: 0.4,
          maxTokens: CAREERS_MAX_TOKENS,
          signal: opts.signal,
          onToken: (token) => {
            for (const object of stream.push(token)) accept(object);
          },
        });
        for (const object of stream.finish()) accept(object);
        await saving;
        streamError = null;
      } catch (error) {
        streamError = error;
      }
    }

    if (cards.length < CAREER_MIN) {
      opts.signal?.throwIfAborted();
      const retry = await client.chat(prompt, {
        model: choice.model,
        reasoning: choice.reasoning,
        sessionId,
        json: true,
        jsonSchema,
        temperature: 0.4,
        maxTokens: CAREERS_RETRY_MAX_TOKENS,
        signal: opts.signal,
      });
      const parsed = careerIdeasSchema.safeParse(extractJson(retry));
      if (parsed.success) {
        for (const idea of parsed.data.careers) accept(idea);
        await saving;
        streamError = null;
      }
    }

    if (cards.length === 0) {
      throw streamError instanceof Error
        ? streamError
        : new Error('The career ideas could not be generated. Try again.');
    }
    return sortByOverall(cards);
  }
}

function extractJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const text = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

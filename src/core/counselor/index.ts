import type { AiJob, CareerPath, CounselorNotes, CounselorWeights, Provider } from '../contracts';
import { callJson, jsonSchemaFor } from '../ai/json';
import { counselorProvider, createJobClient, type JobClient } from '../ai/index';
import {
  careersPrompt,
  counselorContextMessage,
  counselorSystemPrompt,
  notesPrompt,
} from '../ai/prompts';
import { looksTruncated } from '../ai/transport';
import type { ChatMessage } from '../ai/types';
import {
  CAREER_IDEAS_MIN_STUDENT_MESSAGES,
  CHAT_MAX_TOKENS,
  NOTES_MAX_TOKENS,
  NOTES_RECENT_MESSAGES,
} from '../config';
import type { CoreDeps, CounselorPersistence } from '../ports';
import { careerIdeasSchema, counselorNotesSchema } from '../schemas';
import { toCareerPaths } from './careers';
import { buildTranscript, toChatHistory } from './transcript';

const MAX_HISTORY = 40;
/** On the retry only: a slightly larger budget so a cut-off answer can finish. */
const CHAT_RETRY_MAX_TOKENS = CHAT_MAX_TOKENS * 2;
export const NO_REPLY_MESSAGE = 'The counselor did not answer. Try again.';

/** The last `max` stored turns, minus any leading assistant turns, so the model's history starts with the student. */
export function recentTurns<T extends { role: string }>(messages: T[], max = MAX_HISTORY): T[] {
  const recent = messages.slice(-max);
  let start = 0;
  while (start < recent.length && recent[start]!.role === 'assistant') start++;
  return recent.slice(start);
}

export class Counselor {
  /**
   * Provider/model/key per session and job, kept in memory (plan 43): the
   * second turn does not re-read the keychain or settings before sending.
   */
  private readonly jobClients = new Map<string, Promise<JobClient>>();

  constructor(
    private readonly deps: CoreDeps,
    private readonly store: CounselorPersistence,
  ) {}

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

  private async profile() {
    const profile = await this.deps.profile.get();
    if (!profile) throw new Error('Complete onboarding before talking to the counselor.');
    return profile;
  }

  /** Notes only help: a failed read (e.g. migration 004 missing) never blocks the chat or the career ideas. */
  private async notesOrNull(sessionId: number): Promise<CounselorNotes | null> {
    try {
      return await this.store.getNotes(sessionId);
    } catch {
      return null;
    }
  }

  async send(
    sessionId: number,
    text: string,
    onToken?: (token: string) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<string> {
    const [session, profile] = await Promise.all([
      this.store.getSession(sessionId),
      this.profile(),
    ]);
    if (!session) throw new Error(`Unknown counselor session: ${sessionId}`);

    await this.store.addMessage(sessionId, { role: 'user', content: text });
    // The stored messages include the one just written; notes are independent of it.
    const [stored, notes] = await Promise.all([
      this.store.listMessages(sessionId),
      this.notesOrNull(sessionId),
    ]);
    const studentAnswers = stored.filter((message) => message.role === 'user').length;
    // Older turns go as plain answers (frames stripped); the message being
    // answered keeps its intake frame, because the tag and next-topic rules
    // only apply to it and would be lost otherwise.
    const turns = recentTurns(stored);
    const history = toChatHistory(turns);
    const current = turns[turns.length - 1];
    if (current?.role === 'user') history[history.length - 1] = { role: 'user', content: current.content };
    // Stable prefix, then the history, then one short context message: the
    // prefix is identical every turn, so providers can cache it.
    const messages: ChatMessage[] = [
      { role: 'system', content: counselorSystemPrompt(profile) },
      ...history,
      counselorContextMessage(notes, studentAnswers),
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
        temperature: 0.7,
        maxTokens,
        signal: opts.signal,
        onFinish: (finish) => {
          finishReason = finish.finishReason;
        },
        ...(stream && onToken ? { onToken } : {}),
      });

    // Reasoning sometimes eats the budget and leaves an empty or cut-off reply.
    // Retry once with more room, never stream the retry (the first text is on screen).
    let reply = await call(CHAT_MAX_TOKENS, true);
    if (looksTruncated(reply, finishReason)) {
      opts.signal?.throwIfAborted();
      finishReason = null;
      reply = await call(CHAT_RETRY_MAX_TOKENS, false);
    }
    const trimmed = reply.trim();
    if (!trimmed || finishReason === 'length') throw new Error(NO_REPLY_MESSAGE);

    await this.store.addMessage(sessionId, { role: 'assistant', content: trimmed });
    return trimmed;
  }

  async careers(sessionId: number, weights: CounselorWeights): Promise<CareerPath[]> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error(`Unknown counselor session: ${sessionId}`);
    const profile = await this.profile();
    await this.store.setWeights(sessionId, weights);

    const messages = await this.store.listMessages(sessionId);
    const studentMessages = messages.filter((message) => message.role === 'user');
    if (studentMessages.length < CAREER_IDEAS_MIN_STUDENT_MESSAGES) {
      throw new Error('Keep chatting a little longer before generating career ideas.');
    }

    const transcript = buildTranscript(messages);
    const notes = await this.notesOrNull(sessionId);

    const { client, choice } = await this.jobClient(sessionId, 'careers', session.provider);
    const parsed = await callJson({
      schema: careerIdeasSchema,
      messages: careersPrompt(profile, transcript, weights, notes),
      complete: (request, attempt) =>
        client.chat(request, {
          model: choice.model,
          reasoning: choice.reasoning,
          sessionId,
          json: true,
          jsonSchema: jsonSchemaFor(careerIdeasSchema, 'career_ideas') ?? undefined,
          temperature: 0.4,
          maxTokens: attempt === 0 ? 2500 : 4000,
        }),
      logger: this.deps.logger,
    });

    const careers = toCareerPaths(parsed, weights);
    return this.store.saveCareers(sessionId, careers);
  }

  /** Refreshes the running "what we know" notes from the latest messages: one small JSON call, no retry. */
  async updateNotes(sessionId: number): Promise<CounselorNotes | null> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error(`Unknown counselor session: ${sessionId}`);
    const messages = await this.store.listMessages(sessionId);
    if (!messages.some((message) => message.role === 'user')) return null;
    const profile = await this.profile();
    const previous = await this.notesOrNull(sessionId);

    const { client, choice } = await this.jobClient(sessionId, 'notes', session.provider);
    const notes = await callJson({
      schema: counselorNotesSchema,
      messages: notesPrompt(profile, previous, buildTranscript(messages.slice(-NOTES_RECENT_MESSAGES))),
      complete: (request) =>
        client.chat(request, {
          model: choice.model,
          reasoning: choice.reasoning,
          sessionId,
          json: true,
          jsonSchema: jsonSchemaFor(counselorNotesSchema, 'counselor_notes') ?? undefined,
          temperature: 0.1,
          maxTokens: NOTES_MAX_TOKENS,
        }),
      retries: 0,
      logger: this.deps.logger,
    });
    await this.store.setNotes(sessionId, notes);
    return notes;
  }
}

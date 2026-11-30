import { create } from 'zustand';
import i18n from 'i18next';
import { useCore } from '@/app/useCore';
import { MissingKeyError } from '@/core';
import type { CareerIdea, CareerReaction, CounselorWeights, Profile } from '@/core/contracts';
import {
  REQUIRED_AREAS,
  coverageComplete,
  factsFromProfile,
  missingAreas,
  visibleCounselorReply,
} from '@/core/counselor/facts';
import { createTauriSqlClient } from '@/core/adapters/tauri';
import type { Provider } from '@/core/contracts';
import { getDb } from '@/db/client';
import { SqlCounselorStore } from '@/store/counselor';
import { useProfile } from '@/store/profile';
import { getSecret } from '@/store/secrets';
import { getSetting, setSetting } from '@/store/settings';
import { chooseSessionProvider, otherProvider } from './providerChoice';

export interface ChatMessage {
  id: string;
  role: 'counselor' | 'student';
  text: string;
  streaming?: boolean;
}

export type CounselorStatus = 'idle' | 'sending' | 'thinking-careers';

export interface CounselorError {
  /** Where it happened: the chat composer, the career list, or saving a career. */
  scope: 'chat' | 'careers' | 'save';
  missingKey: boolean;
  message: string;
  /** Set when the other provider has a stored key: the note offers to switch to it and retry. */
  switchTo?: Provider;
}

export const DEFAULT_WEIGHTS: CounselorWeights = { passions: 5, strengths: 5, goals: 5, earning: 5 };

/** The coverage gate, mirrored from the core so the button can explain itself. */
export function counselorCoverage(profile: Profile | null): {
  complete: boolean;
  missing: string[];
  covered: number;
  total: number;
} {
  const facts = factsFromProfile(profile?.counselorFacts);
  const missing = missingAreas(facts);
  return {
    complete: coverageComplete(facts),
    missing,
    covered: REQUIRED_AREAS.length - missing.length,
    total: REQUIRED_AREAS.length,
  };
}

interface CounselorState {
  sessionId: number | null;
  messages: ChatMessage[];
  weights: CounselorWeights;
  careers: CareerIdea[];
  /** Ids of the newest batch, so the list shows it first and refinement knows what to send. */
  latestBatchIds: string[] | null;
  status: CounselorStatus;
  error: CounselorError | null;
  /** The student text that did not get a reply, so "Try again" can resend it unchanged. */
  pending: { text: string } | null;
  loaded: boolean;
  /** Aborts the reply in flight; the partial text stays on screen. */
  abort: AbortController | null;
  ensureLoaded(): Promise<void>;
  sendAnswer(text: string): Promise<void>;
  /** Stops the reply in flight, keeping whatever text already arrived. */
  stop(): void;
  retry(): Promise<void>;
  switchProviderAndRetry(): Promise<void>;
  generateCareers(): Promise<void>;
  toggleSaved(careerId: string): Promise<void>;
  react(careerId: string, reaction: CareerReaction['reaction'] | null, why?: string): Promise<void>;
  setWeight(dimension: keyof CounselorWeights, value: number): void;
  reset(): Promise<void>;
}

const tc = (key: string, options?: Record<string, unknown>): string =>
  i18n.t(key, { ns: 'counselor', ...options }) as string;

let idCounter = 0;
const uid = () => `m${++idCounter}`;

function isMissingKey(err: unknown): boolean {
  if (err instanceof MissingKeyError) return true;
  // counselorProvider() throws a plain Error when no key is configured at all.
  return err instanceof Error && err.message.startsWith('No AI key configured');
}

function errorFrom(err: unknown, scope: CounselorError['scope']): CounselorError {
  return {
    scope,
    missingKey: isMissingKey(err),
    message: err instanceof Error ? err.message : String(err),
  };
}

/** The other provider, when it has a stored key. Never throws: a failed lookup just means no switch button. */
async function switchOptionFor(sessionId: number | null): Promise<Provider | undefined> {
  if (sessionId === null) return undefined;
  try {
    const db = await getDb();
    const rows = await db.select<{ provider: string }[]>(
      'SELECT provider FROM counselor_session WHERE id = $1',
      [sessionId],
    );
    const current = rows[0]?.provider;
    if (current !== 'openrouter' && current !== 'opencode' && current !== 'commandcode') return undefined;
    const other = otherProvider(current);
    const key = await getSecret(other);
    return key?.trim() ? other : undefined;
  } catch {
    return undefined;
  }
}

async function failureFrom(
  err: unknown,
  scope: CounselorError['scope'],
  sessionId: number | null,
): Promise<CounselorError> {
  const base = errorFrom(err, scope);
  if (base.missingKey) return base;
  const switchTo = await switchOptionFor(sessionId);
  return switchTo ? { ...base, switchTo } : base;
}

/**
 * The provider sync runs once per session in memory: the setting and the keys
 * are read together, and the UPDATE only runs when the choice changes. This is
 * the pre-send chatter plan 43 removes (no unconditional write every turn).
 */
let appliedProvider: { sessionId: number; provider: Provider | null } | null = null;

async function syncSessionProvider(sessionId: number): Promise<void> {
  if (appliedProvider?.sessionId === sessionId) return;
  const [setting, openrouter, opencode, commandcode] = await Promise.all([
    getSetting('default_provider'),
    getSecret('openrouter'),
    getSecret('opencode'),
    getSecret('commandcode'),
  ]);
  const keys: Record<Provider, string | null> = { openrouter, opencode, commandcode };
  const provider = chooseSessionProvider(setting, (p) => Boolean(keys[p]?.trim()));
  appliedProvider = { sessionId, provider };
  if (!provider) return;
  const db = await getDb();
  await db.execute('UPDATE counselor_session SET provider = $1 WHERE id = $2', [provider, sessionId]);
}

let persistence: Promise<SqlCounselorStore> | null = null;
function store(): Promise<SqlCounselorStore> {
  persistence ??= createTauriSqlClient().then((sql) => new SqlCounselorStore(sql));
  return persistence;
}

/**
 * The core stores the student's message before the AI call, so a failed call leaves it in the DB.
 * Resending it unchanged would store it twice. If the newest stored row is that same user message,
 * delete it so the retry stores it once. If the failure came before the write, the newest row is
 * an assistant reply (or another text) and nothing is deleted.
 */
async function dropUnsentDuplicate(sessionId: number, text: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ id: number; role: string; content: string }[]>(
    'SELECT id, role, content FROM counselor_message WHERE session_id = $1 ORDER BY id DESC LIMIT 1',
    [sessionId],
  );
  const last = rows[0];
  if (!last || last.role !== 'user' || last.content !== text) return;
  await db.execute('DELETE FROM counselor_message WHERE id = $1', [last.id]);
}

async function ensureSession(): Promise<number> {
  const existing = useCounselor.getState().sessionId;
  if (existing !== null) return existing;
  const { sessionId } = await useCore().counselor.start();
  useCounselor.setState({ sessionId });
  return sessionId;
}

/** One paint per animation frame: a token burst never re-renders the log per token. */
function scheduleFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return setTimeout(callback, 16) as unknown as number;
}

function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
}

/** Streams one exchange with the AI. The core persists the facts and returns the visible reply. */
async function runSend(text: string): Promise<void> {
  const counselorId = uid();
  const abort = new AbortController();
  useCounselor.setState((s) => ({
    status: 'sending',
    pending: { text },
    error: null,
    abort,
    messages: [...s.messages, { id: counselorId, role: 'counselor', text: '', streaming: true }],
  }));

  let raw = '';
  let frame: number | null = null;
  const paint = () => {
    frame = null;
    const visible = visibleCounselorReply(raw);
    useCounselor.setState((s) => ({
      messages: s.messages.map((m) => (m.id === counselorId ? { ...m, text: visible } : m)),
    }));
  };
  const onToken = (token: string) => {
    raw += token;
    if (frame === null) frame = scheduleFrame(paint);
  };

  try {
    const sessionId = await ensureSession();
    await syncSessionProvider(sessionId);
    const reply = await useCore().counselor.send(sessionId, text, onToken, {
      signal: abort.signal,
    });
    if (frame !== null) {
      cancelFrame(frame);
      frame = null;
    }
    useCounselor.setState((s) => ({
      messages: s.messages.map((m) =>
        m.id === counselorId ? { ...m, text: reply, streaming: false } : m,
      ),
      status: 'idle' as const,
      pending: null,
    }));
  } catch (err) {
    if (frame !== null) {
      cancelFrame(frame);
      frame = null;
    }
    // A stopped reply is not a failure: keep the partial text and clear the spinner.
    if (abort.signal.aborted) {
      useCounselor.setState((s) => ({
        status: 'idle',
        error: null,
        messages: s.messages.flatMap((m) => {
          if (m.id !== counselorId) return [m];
          if (m.text === '') return [];
          return [{ ...m, streaming: false }];
        }),
      }));
      return;
    }
    const failure = await failureFrom(err, 'chat', useCounselor.getState().sessionId);
    useCounselor.setState((s) => ({
      status: 'idle',
      error: failure,
      messages: s.messages.flatMap((m) => {
        if (m.id !== counselorId) return [m];
        if (m.text === '') return [];
        return [{ ...m, streaming: false }];
      }),
    }));
  } finally {
    useCounselor.setState({ abort: null });
  }
}

/** Merges cards by id, keeping the existing list order and appending new ones. */
function mergeCards(list: CareerIdea[], incoming: readonly CareerIdea[]): CareerIdea[] {
  const byId = new Map(list.map((card) => [card.id, card]));
  for (const card of incoming) byId.set(card.id, { ...byId.get(card.id), ...card });
  return [...byId.values()];
}

/**
 * Slider changes are saved to the profile shortly after the last move: the
 * weights survive a new conversation and feed the career ordering.
 */
let weightsTimer: ReturnType<typeof setTimeout> | undefined;
function persistWeights(weights: CounselorWeights): void {
  clearTimeout(weightsTimer);
  weightsTimer = setTimeout(() => {
    weightsTimer = undefined;
    const profile = useProfile.getState().profile;
    if (!profile) return;
    void useProfile.getState().update({ weights }).catch(() => undefined);
  }, 350);
}

export const useCounselor = create<CounselorState>((set, get) => ({
  sessionId: null,
  messages: [],
  weights: DEFAULT_WEIGHTS,
  careers: [],
  latestBatchIds: null,
  status: 'idle',
  error: null,
  pending: null,
  loaded: false,
  abort: null,

  ensureLoaded() {
    if (get().loaded) return Promise.resolve();
    loadPromise ??= loadLatest().finally(() => {
      loadPromise = null;
    });
    return loadPromise;
  },

  async sendAnswer(raw) {
    const text = raw.trim();
    if (!text || get().status !== 'idle') return;
    set((s) => ({
      error: null,
      pending: null,
      messages: [...s.messages, { id: uid(), role: 'student', text }],
    }));
    await runSend(text);
  },

  stop() {
    get().abort?.abort();
  },

  async retry() {
    const { error, pending, status, sessionId } = get();
    if (status !== 'idle' || !error) return;
    if (error.scope === 'careers') return get().generateCareers();
    if (error.scope === 'chat' && pending) {
      try {
        if (sessionId !== null) await dropUnsentDuplicate(sessionId, pending.text);
      } catch (err) {
        set({ error: errorFrom(err, 'chat') });
        return;
      }
      return runSend(pending.text);
    }
  },

  async switchProviderAndRetry() {
    const { error } = get();
    if (!error?.switchTo) return;
    try {
      await setSetting('default_provider', error.switchTo);
    } catch (err) {
      set({ error: errorFrom(err, error.scope) });
      return;
    }
    // retry() resends through runSend or generateCareers, which sync the session provider first.
    await get().retry();
  },

  async generateCareers() {
    const { sessionId, status, careers, latestBatchIds, weights } = get();
    if (sessionId === null || status !== 'idle') return;
    const coverage = counselorCoverage(useProfile.getState().profile);
    if (!coverage.complete) {
      // Never a silent no-op: say which core areas the counselor still needs.
      const areas = coverage.missing.map((area) => tc(`profile.areas.${area}`)).join(', ');
      set({
        error: { scope: 'careers', missingKey: false, message: tc('errors.gateClosed', { areas }) },
      });
      return;
    }

    const previous = latestBatchIds
      ? careers.filter((card) => latestBatchIds.includes(card.id))
      : undefined;
    const reactions = (previous ?? [])
      .map((card) => card.reaction)
      .filter((reaction): reaction is CareerReaction => Boolean(reaction));

    set({ status: 'thinking-careers', error: null });
    const arrived = new Set<string>();
    try {
      await syncSessionProvider(sessionId);
      const fresh = await useCore().counselor.careers(sessionId, weights, {
        ...(previous ? { previous } : {}),
        reactions,
        // Cards appear one by one as each JSON object closes.
        onIdea: (idea) => {
          arrived.add(idea.id);
          set((s) => ({ careers: mergeCards(s.careers, [idea]) }));
        },
      });
      set((s) => ({
        careers: mergeCards(s.careers, fresh),
        latestBatchIds: fresh.map((card) => card.id),
        status: 'idle',
      }));
    } catch (err) {
      if (arrived.size > 0) {
        // Part of the batch arrived: show it instead of throwing it away.
        set({ status: 'idle', latestBatchIds: [...arrived] });
        return;
      }
      const failure = await failureFrom(err, 'careers', sessionId);
      set({ status: 'idle', error: failure });
    }
  },

  async toggleSaved(careerId) {
    const card = get().careers.find((c) => c.id === careerId);
    if (!card) return;
    const saved = !card.saved;
    try {
      await (await store()).setCareerSaved(careerId, saved);
      set((s) => ({
        careers: s.careers.map((c) => (c.id === careerId ? { ...c, saved } : c)),
      }));
    } catch (err) {
      set({ error: errorFrom(err, 'save') });
    }
  },

  async react(careerId, reaction, why) {
    const value: CareerReaction | null =
      reaction === null ? null : { careerId, reaction, ...(why?.trim() ? { why: why.trim() } : {}) };
    set((s) => ({
      careers: s.careers.map((c) => (c.id === careerId ? { ...c, reaction: value } : c)),
    }));
    try {
      await (await store()).setCareerReaction(careerId, value);
    } catch (err) {
      set({ error: errorFrom(err, 'save') });
    }
  },

  setWeight(dimension, value) {
    const weights = { ...get().weights, [dimension]: value };
    set({ weights });
    persistWeights(weights);
  },

  async reset() {
    const { sessionId, status } = get();
    if (status !== 'idle') return;
    if (sessionId !== null) {
      // No store method closes a session; mark it so the next launch does not resume it.
      const db = await getDb();
      await db.execute("UPDATE counselor_session SET status = 'closed' WHERE id = $1", [sessionId]);
    }
    appliedProvider = null;
    set({
      sessionId: null,
      messages: [],
      careers: [],
      latestBatchIds: null,
      error: null,
      pending: null,
      abort: null,
    });
  },
}));

let loadPromise: Promise<void> | null = null;

/** Forgets the counselor on this screen (used when all local data is deleted). */
export function resetCounselorState(): void {
  appliedProvider = null;
  useCounselor.setState({
    sessionId: null,
    messages: [],
    weights: DEFAULT_WEIGHTS,
    careers: [],
    latestBatchIds: null,
    status: 'idle',
    error: null,
    pending: null,
    loaded: false,
    abort: null,
  });
}

/** The newest batch in a stored list: the highest batch number, everything else is history. */
function latestBatch(ideas: readonly CareerIdea[]): string[] {
  const max = ideas.reduce((value, idea) => Math.max(value, idea.batch), 0);
  return ideas.filter((idea) => idea.batch === max).map((idea) => idea.id);
}

/** Resumes the newest active session that has messages; otherwise starts empty and waits for the student. */
async function loadLatest(): Promise<void> {
  const profileState = useProfile.getState();
  if (!profileState.loaded) await profileState.load();
  // Without a profile the screen shows an empty state; stay unloaded so a later visit re-checks.
  const profile = useProfile.getState().profile;
  if (!profile) return;

  const db = await getDb();
  const rows = await db.select<{ id: number }[]>(
    "SELECT id FROM counselor_session WHERE status = 'active' ORDER BY id DESC LIMIT 1",
  );
  const sessionId = rows[0] ? Number(rows[0].id) : null;
  if (sessionId === null) {
    useCounselor.setState({
      loaded: true,
      sessionId: null,
      messages: [],
      weights: profile.weights ?? DEFAULT_WEIGHTS,
      latestBatchIds: null,
    });
    return;
  }

  const persisted = await store();
  const stored = await persisted.listMessages(sessionId);
  const session = await persisted.getSession(sessionId);
  const careers = await persisted.listCareerIdeas(sessionId);
  const messages: ChatMessage[] = stored
    .filter((message) => message.content.trim() !== '')
    .map((message) => ({
      id: uid(),
      role: message.role === 'user' ? 'student' : 'counselor',
      text: message.content,
    }));
  // The student's last message never got a reply: keep it, and offer to resend it.
  const last = stored[stored.length - 1];
  const unanswered =
    last?.role === 'user' && last.content.trim() !== '' ? { text: last.content } : null;
  useCounselor.setState({
    loaded: true,
    sessionId,
    messages,
    weights: session?.weights ?? profile.weights ?? DEFAULT_WEIGHTS,
    careers,
    latestBatchIds: careers.length > 0 ? latestBatch(careers) : null,
    pending: unanswered,
    error: unanswered ? { scope: 'chat', missingKey: false, message: tc('errors.noReply') } : null,
  });
}

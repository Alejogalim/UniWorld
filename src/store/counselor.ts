import { invoke } from '@tauri-apps/api/core';
import type { CareerIdea, CareerReaction, CounselorWeights, Provider } from '../core/contracts';
import type { CounselorPersistence, CounselorSession, StoredMessage } from '../core/ports';

interface SessionRow {
  id: number;
  provider: Provider;
  weights_json: string | null;
}

interface MessageRow {
  role: 'user' | 'assistant';
  content: string;
}

/** A `career_path` row as the Rust store returns it. */
interface CareerRow {
  id: number;
  title: string;
  summary: string;
  why_you: string;
  degree_keywords_json: string;
  fit_breakdown_json: string;
  saved: number;
  kind: string | null;
  next_steps_json: string | null;
  field_of_study: string | null;
  overall: number | null;
  facts_json: string | null;
  batch: number | null;
  reaction: string | null;
  reaction_why: string | null;
}

/** A career idea on its way to `db_career_add`; JSON columns travel as strings. */
interface CareerWrite {
  title: string;
  summary: string;
  whyYou: string;
  degreeKeywordsJson: string;
  fitBreakdownJson: string;
  kind: string;
  nextStepsJson: string;
  fieldOfStudy: string;
  overall: number;
  factsJson: string | null;
  batch: number;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function readReaction(row: CareerRow): CareerReaction | null {
  if (row.reaction !== 'more_like_this' && row.reaction !== 'not_for_me') return null;
  return {
    careerId: String(row.id),
    reaction: row.reaction,
    ...(row.reaction_why ? { why: row.reaction_why } : {}),
  };
}

/** Counselor history behind the Rust `db_counselor_*` / `db_career_*` commands. */
export class TauriCounselorStore implements CounselorPersistence {
  async createSession(provider: Provider, weights?: CounselorWeights | null): Promise<number> {
    return invoke<number>('db_counselor_session_create', {
      provider,
      weightsJson: weights ? JSON.stringify(weights) : null,
      startedAt: new Date().toISOString(),
    });
  }

  async getSession(sessionId: number): Promise<CounselorSession | null> {
    const row = await invoke<SessionRow | null>('db_counselor_session_get', { id: sessionId });
    if (!row) return null;
    return {
      id: Number(row.id),
      provider: row.provider,
      weights: parseJson<CounselorWeights | null>(row.weights_json, null),
    };
  }

  async setWeights(sessionId: number, weights: CounselorWeights): Promise<void> {
    await invoke<void>('db_counselor_session_weights', {
      id: sessionId,
      weightsJson: JSON.stringify(weights),
    });
  }

  async addMessage(sessionId: number, message: StoredMessage): Promise<void> {
    await invoke<void>('db_counselor_message_add', {
      sessionId,
      role: message.role,
      content: message.content,
      createdAt: new Date().toISOString(),
    });
  }

  async listMessages(sessionId: number): Promise<StoredMessage[]> {
    const rows = await invoke<MessageRow[]>('db_counselor_messages', { sessionId });
    return rows.map((row) => ({ role: row.role, content: row.content }));
  }

  async saveCareerIdeas(
    sessionId: number,
    ideas: Omit<CareerIdea, 'id' | 'saved'>[],
  ): Promise<CareerIdea[]> {
    const writes: CareerWrite[] = ideas.map((idea) => ({
      title: idea.title,
      summary: idea.summary,
      whyYou: idea.whyYou,
      degreeKeywordsJson: JSON.stringify(idea.degreeKeywords),
      fitBreakdownJson: JSON.stringify(idea.fitBreakdown),
      kind: idea.kind,
      nextStepsJson: JSON.stringify(idea.nextSteps),
      fieldOfStudy: idea.fieldOfStudy,
      overall: idea.overall,
      factsJson: idea.facts ? JSON.stringify(idea.facts) : null,
      batch: idea.batch,
    }));
    const ids = await invoke<number[]>('db_career_add', { sessionId, ideas: writes });
    return ideas.map((idea, index) => ({ ...idea, id: String(ids[index]!), saved: false }));
  }

  async listCareerIdeas(sessionId: number): Promise<CareerIdea[]> {
    const rows = await invoke<CareerRow[]>('db_career_list', { sessionId });
    return rows.map((row) => this.mapCareer(row));
  }

  async listSavedCareers(): Promise<CareerIdea[]> {
    const rows = await invoke<CareerRow[]>('db_career_saved');
    return rows.map((row) => this.mapCareer(row));
  }

  private mapCareer(row: CareerRow): CareerIdea {
    const kind = row.kind === 'safe' || row.kind === 'stretch' ? row.kind : 'fit';
    return {
      id: String(row.id),
      title: row.title,
      summary: row.summary,
      whyYou: row.why_you,
      kind,
      facts: parseJson(row.facts_json, null),
      nextSteps: parseJson<string[]>(row.next_steps_json, []),
      fieldOfStudy: row.field_of_study ?? '',
      degreeKeywords: parseJson<string[]>(row.degree_keywords_json, []),
      fitBreakdown: parseJson<Record<string, number>>(row.fit_breakdown_json, {}),
      overall: typeof row.overall === 'number' ? row.overall : 0,
      batch: typeof row.batch === 'number' ? row.batch : 0,
      saved: Boolean(row.saved),
      reaction: readReaction(row),
    };
  }

  async setCareerSaved(careerId: string, saved: boolean): Promise<void> {
    await invoke<void>('db_career_set_saved', { id: Number(careerId), saved });
  }

  async setCareerReaction(careerId: string, reaction: CareerReaction | null): Promise<void> {
    await invoke<void>('db_career_set_reaction', {
      id: Number(careerId),
      reaction: reaction?.reaction ?? null,
      why: reaction?.why ?? null,
    });
  }

  async listCareerReactions(sessionId: number): Promise<CareerReaction[]> {
    const careers = await this.listCareerIdeas(sessionId);
    return careers
      .map((career) => career.reaction)
      .filter((reaction): reaction is CareerReaction => reaction !== null);
  }
}

// ---------------------------------------------------------------- session helpers

/** The provider a session was started with; null when the session is gone. */
export async function sessionProvider(sessionId: number): Promise<string | null> {
  const row = await invoke<{ provider: string } | null>('db_counselor_session_get', {
    id: sessionId,
  });
  return row?.provider ?? null;
}

/** Records the provider this session actually talks to. */
export function setSessionProvider(sessionId: number, provider: Provider): Promise<void> {
  return invoke<void>('db_counselor_session_provider', { id: sessionId, provider });
}

/** Marks a session so the next launch does not resume it. */
export function closeSession(sessionId: number): Promise<void> {
  return invoke<void>('db_counselor_session_status', { id: sessionId, status: 'closed' });
}

/** The newest active session, or null when the student has never talked to the counselor. */
export function latestActiveSession(): Promise<number | null> {
  return invoke<number | null>('db_counselor_active_session');
}

/**
 * The core stores the student's message before the AI call, so a failed call leaves it in the DB.
 * Resending it unchanged would store it twice. If the newest stored row is that same user message,
 * delete it so the retry stores it once. If the failure came before the write, the newest row is
 * an assistant reply (or another text) and nothing is deleted.
 */
export async function dropUnsentMessage(sessionId: number, text: string): Promise<void> {
  const last = await invoke<{ id: number; role: string; content: string } | null>(
    'db_counselor_last_message',
    { sessionId },
  );
  if (!last || last.role !== 'user' || last.content !== text) return;
  await invoke<void>('db_counselor_message_delete', { id: last.id });
}

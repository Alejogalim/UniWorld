import type { CareerIdea, CareerReaction, CounselorWeights, Provider } from '../core/contracts';
import type {
  CounselorPersistence,
  CounselorSession,
  SqlClient,
  StoredMessage,
} from '../core/ports';

interface SessionRow {
  id: number;
  provider: Provider;
  weights_json: string | null;
}

interface MessageRow {
  role: 'user' | 'assistant';
  content: string;
}

interface CareerRow {
  id: number;
  title: string;
  summary: string;
  why_you: string;
  degree_keywords_json: string;
  fit_breakdown_json: string;
  saved: number | boolean;
  kind: string | null;
  next_steps_json: string | null;
  field_of_study: string | null;
  overall: number | null;
  facts_json: string | null;
  batch: number | null;
  reaction: string | null;
  reaction_why: string | null;
}

/** The columns every career read uses, in one place. */
const CAREER_COLUMNS =
  'id, title, summary, why_you, degree_keywords_json, fit_breakdown_json, saved, ' +
  'kind, next_steps_json, field_of_study, overall, facts_json, batch, reaction, reaction_why';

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

/** SQL-backed counselor history (tables from Design §6, v2 columns from migration 010). */
export class SqlCounselorStore implements CounselorPersistence {
  constructor(private readonly sql: SqlClient) {}

  /**
   * tauri-plugin-sql returns `lastInsertId` from execute; bun:sqlite provides
   * `lastInsertRowid`. Fall back to last_insert_rowid() for other adapters.
   */
  private async insertId(statement: string, params: unknown[]): Promise<number> {
    const result = await this.sql.execute(statement, params);
    if (result && typeof result.lastInsertId === 'number') return result.lastInsertId;
    const rows = await this.sql.query<{ id: number }>('SELECT last_insert_rowid() AS id');
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('Could not read the inserted row id');
    return Number(id);
  }

  async createSession(provider: Provider, weights?: CounselorWeights | null): Promise<number> {
    return this.insertId(
      'INSERT INTO counselor_session (started_at, provider, weights_json, status) VALUES (?, ?, ?, ?)',
      [new Date().toISOString(), provider, weights ? JSON.stringify(weights) : null, 'active'],
    );
  }

  async getSession(sessionId: number): Promise<CounselorSession | null> {
    const rows = await this.sql.query<SessionRow>(
      'SELECT id, provider, weights_json FROM counselor_session WHERE id = ? LIMIT 1',
      [sessionId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      provider: row.provider,
      weights: parseJson<CounselorWeights | null>(row.weights_json, null),
    };
  }

  async setWeights(sessionId: number, weights: CounselorWeights): Promise<void> {
    await this.sql.execute('UPDATE counselor_session SET weights_json = ? WHERE id = ?', [
      JSON.stringify(weights),
      sessionId,
    ]);
  }

  async addMessage(sessionId: number, message: StoredMessage): Promise<void> {
    await this.sql.execute(
      'INSERT INTO counselor_message (session_id, role, content, created_at) VALUES (?, ?, ?, ?)',
      [sessionId, message.role, message.content, new Date().toISOString()],
    );
  }

  async listMessages(sessionId: number): Promise<StoredMessage[]> {
    const rows = await this.sql.query<MessageRow>(
      'SELECT role, content FROM counselor_message WHERE session_id = ? ORDER BY id ASC',
      [sessionId],
    );
    return rows.map((row) => ({ role: row.role, content: row.content }));
  }

  async saveCareerIdeas(
    sessionId: number,
    ideas: Omit<CareerIdea, 'id' | 'saved'>[],
  ): Promise<CareerIdea[]> {
    const saved: CareerIdea[] = [];
    for (const idea of ideas) {
      const id = await this.insertId(
        'INSERT INTO career_path (session_id, title, summary, why_you, degree_keywords_json, ' +
          'fit_breakdown_json, saved, kind, next_steps_json, field_of_study, overall, facts_json, batch) ' +
          'VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)',
        [
          sessionId,
          idea.title,
          idea.summary,
          idea.whyYou,
          JSON.stringify(idea.degreeKeywords),
          JSON.stringify(idea.fitBreakdown),
          idea.kind,
          JSON.stringify(idea.nextSteps),
          idea.fieldOfStudy,
          idea.overall,
          idea.facts ? JSON.stringify(idea.facts) : null,
          idea.batch,
        ],
      );
      saved.push({ ...idea, id: String(id), saved: false });
    }
    return saved;
  }

  async listCareerIdeas(sessionId: number): Promise<CareerIdea[]> {
    const rows = await this.sql.query<CareerRow>(
      `SELECT ${CAREER_COLUMNS} FROM career_path WHERE session_id = ? ORDER BY id ASC`,
      [sessionId],
    );
    return rows.map((row) => this.mapCareer(row));
  }

  async listSavedCareers(): Promise<CareerIdea[]> {
    const rows = await this.sql.query<CareerRow>(
      `SELECT ${CAREER_COLUMNS} FROM career_path WHERE saved = 1 ORDER BY id DESC`,
    );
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
    await this.sql.execute('UPDATE career_path SET saved = ? WHERE id = ?', [
      saved ? 1 : 0,
      Number(careerId),
    ]);
  }

  async setCareerReaction(careerId: string, reaction: CareerReaction | null): Promise<void> {
    await this.sql.execute('UPDATE career_path SET reaction = ?, reaction_why = ? WHERE id = ?', [
      reaction?.reaction ?? null,
      reaction?.why ?? null,
      Number(careerId),
    ]);
  }

  async listCareerReactions(sessionId: number): Promise<CareerReaction[]> {
    const rows = await this.sql.query<CareerRow>(
      `SELECT ${CAREER_COLUMNS} FROM career_path WHERE session_id = ? AND reaction IS NOT NULL ORDER BY id ASC`,
      [sessionId],
    );
    return rows
      .map((row) => readReaction(row))
      .filter((reaction): reaction is CareerReaction => reaction !== null);
  }
}

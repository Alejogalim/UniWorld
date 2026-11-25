import { create } from 'zustand';
import type { TrackedStatus } from '@/core/contracts';
import { getDb } from '@/db/client';

export interface TrackedUni {
  id: number;
  rorId: string;
  name: string;
  city: string | null;
  countryCode: string;
  programName: string;
  /** The program the detail page was opened with when it was added; null for rows saved before migration 003. */
  detailProgram: string | null;
  status: TrackedStatus;
  /** YYYY-MM-DD */
  deadline: string | null;
  /** The sourced deadline text behind `deadline`, as it was when added or last re-checked. */
  deadlineFact: { value: string; sourceUrl: string; quote: string } | null;
  /** When the detail page that produced `deadlineFact` was last checked; null for unverified rows. */
  checkedAt: string | null;
  requiredExams: string[];
  language: string | null;
  notes: string;
  addedAt: string;
  updatedAt: string;
}

export interface TrackedInput {
  rorId: string;
  name: string;
  city: string | null;
  countryCode: string;
  programName: string;
  detailProgram?: string | null;
  status?: TrackedStatus;
  deadline: string | null;
  deadlineFact?: { value: string; sourceUrl: string; quote: string } | null;
  checkedAt?: string | null;
  requiredExams: string[];
  language: string | null;
  notes?: string;
}

/** Fields the Uni Manager may edit. */
export type TrackedPatch = Partial<
  Pick<
    TrackedUni,
    | 'programName'
    | 'status'
    | 'deadline'
    | 'deadlineFact'
    | 'checkedAt'
    | 'requiredExams'
    | 'language'
    | 'notes'
  >
>;

interface TrackedRow {
  id: number;
  ror_id: string;
  name: string | null;
  city: string | null;
  country_code: string | null;
  program_name: string;
  detail_program: string | null;
  status: TrackedStatus;
  deadline: string | null;
  deadline_fact_json: string | null;
  checked_at: string | null;
  required_exams_json: string | null;
  language: string | null;
  notes: string | null;
  added_at: string;
  updated_at: string;
}

const COLUMNS =
  'id, ror_id, name, city, country_code, program_name, detail_program, status, deadline, deadline_fact_json, checked_at, required_exams_json, language, notes, added_at, updated_at';

/** A saved deadline fact; corrupt JSON or a malformed shape reads as no fact (boring failure). */
function parseFact(json: string | null): TrackedUni['deadlineFact'] {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'value' in parsed &&
      'sourceUrl' in parsed &&
      'quote' in parsed &&
      typeof parsed.value === 'string' &&
      typeof parsed.sourceUrl === 'string' &&
      typeof parsed.quote === 'string'
    ) {
      const { value, sourceUrl, quote } = parsed;
      return { value, sourceUrl, quote };
    }
    return null;
  } catch {
    return null;
  }
}

function fromRow(row: TrackedRow): TrackedUni {
  let requiredExams: string[] = [];
  if (row.required_exams_json) {
    try {
      const parsed: unknown = JSON.parse(row.required_exams_json);
      if (Array.isArray(parsed)) requiredExams = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      requiredExams = [];
    }
  }
  return {
    id: row.id,
    rorId: row.ror_id,
    name: row.name ?? '',
    city: row.city,
    countryCode: row.country_code ?? '',
    programName: row.program_name,
    detailProgram: row.detail_program,
    status: row.status,
    deadline: row.deadline,
    deadlineFact: parseFact(row.deadline_fact_json),
    checkedAt: row.checked_at,
    requiredExams,
    language: row.language,
    notes: row.notes ?? '',
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

const sameProgram = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

interface TrackedState {
  items: TrackedUni[];
  loaded: boolean;
  load(): Promise<void>;
  /** Idempotent per (rorId, programName, case-insensitive): returns the existing row instead of duplicating. */
  add(input: TrackedInput): Promise<TrackedUni>;
  /** Optimistic: applies the patch at once; reverts and rethrows if the write fails. */
  update(id: number, patch: TrackedPatch): Promise<void>;
  remove(id: number): Promise<void>;
  find(rorId: string, programName: string): TrackedUni | undefined;
}

export const useTracked = create<TrackedState>((set, get) => ({
  items: [],
  loaded: false,

  async load() {
    const db = await getDb();
    const rows = await db.select<TrackedRow[]>(`SELECT ${COLUMNS} FROM tracked_uni ORDER BY id`);
    set({ items: rows.map(fromRow), loaded: true });
  },

  async add(input) {
    const existing = get().find(input.rorId, input.programName);
    if (existing) return existing;

    const db = await getDb();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO tracked_uni (ror_id, name, city, country_code, program_name, status, deadline, deadline_fact_json, checked_at, required_exams_json, language, notes, added_at, updated_at, detail_program)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14)`,
      [
        input.rorId,
        input.name,
        input.city,
        input.countryCode,
        input.programName,
        input.status ?? 'considering',
        input.deadline,
        input.deadlineFact ? JSON.stringify(input.deadlineFact) : null,
        input.checkedAt ?? null,
        JSON.stringify(input.requiredExams),
        input.language,
        input.notes ?? '',
        now,
        input.detailProgram ?? null,
      ],
    );
    const rows = await db.select<TrackedRow[]>(
      `SELECT ${COLUMNS} FROM tracked_uni WHERE ror_id = $1 AND lower(program_name) = lower($2) ORDER BY id DESC LIMIT 1`,
      [input.rorId, input.programName],
    );
    if (rows.length === 0) throw new Error('The university was not saved. Try again.');
    const added = fromRow(rows[0]);
    set((s) => ({ items: [...s.items.filter((i) => i.id !== added.id), added].sort((a, b) => a.id - b.id) }));
    return added;
  },

  async update(id, patch) {
    const before = get().items.find((i) => i.id === id);
    if (!before) throw new Error('This university is no longer in your list.');
    const next: TrackedUni = { ...before, ...patch, updatedAt: new Date().toISOString() };
    const replace = (uni: TrackedUni) => set((s) => ({ items: s.items.map((i) => (i.id === id ? uni : i)) }));

    replace(next);
    try {
      const db = await getDb();
      await db.execute(
        `UPDATE tracked_uni SET program_name = $1, status = $2, deadline = $3, deadline_fact_json = $4,
           checked_at = $5, required_exams_json = $6, language = $7, notes = $8, updated_at = $9 WHERE id = $10`,
        [
          next.programName,
          next.status,
          next.deadline,
          next.deadlineFact ? JSON.stringify(next.deadlineFact) : null,
          next.checkedAt,
          JSON.stringify(next.requiredExams),
          next.language,
          next.notes,
          next.updatedAt,
          id,
        ],
      );
    } catch (err) {
      // Restore only this row: other rows may have changed while the write was pending.
      set((s) => ({ items: s.items.map((i) => (i.id === id ? before : i)) }));
      throw err;
    }
  },

  async remove(id) {
    const index = get().items.findIndex((i) => i.id === id);
    const removed = index >= 0 ? get().items[index] : undefined;
    set((s) => ({ items: s.items.filter((i) => i.id !== id) }));
    try {
      const db = await getDb();
      await db.execute('DELETE FROM tracked_uni WHERE id = $1', [id]);
    } catch (err) {
      // Put back only the removed row, at its old position, unless it has already reappeared.
      if (removed) {
        set((s) => {
          if (s.items.some((i) => i.id === removed.id)) return {};
          const items = [...s.items];
          items.splice(Math.min(index, items.length), 0, removed);
          return { items };
        });
      }
      throw err;
    }
  },

  find(rorId, programName) {
    // Matches the edited program name or the one the detail page was added with.
    return get().items.find(
      (i) =>
        i.rorId === rorId &&
        (sameProgram(i.programName, programName) || (i.detailProgram !== null && sameProgram(i.detailProgram, programName))),
    );
  },
}));

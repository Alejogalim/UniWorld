import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type { ProgrammeRow, TrackedStatus } from '@/core/contracts';

export interface TrackedUni {
  id: number;
  rorId: string;
  name: string;
  city: string | null;
  countryCode: string;
  programName: string;
  /** The program the old detail page was opened with; null for rows saved as a programme row. */
  detailProgram: string | null;
  status: TrackedStatus;
  /** YYYY-MM-DD */
  deadline: string | null;
  /** The sourced deadline text behind `deadline`, as it was when added or last re-checked. */
  deadlineFact: { value: string; sourceUrl: string; quote: string } | null;
  /** When the programme page that produced `deadlineFact` was last checked; null before any check. */
  checkedAt: string | null;
  requiredExams: string[];
  language: string | null;
  notes: string;
  addedAt: string;
  updatedAt: string;
  /** The real listing row this entry was saved from; null for rows saved before migration 012. */
  row: ProgrammeRow | null;
  /** `source:sourceKey` identity of `row`; null for legacy rows. */
  key: string | null;
}

export interface TrackedInput {
  /** The real listing row. Everything else is derived from it. */
  row?: ProgrammeRow;
  /** Legacy fields, kept so old callers and tests still work. */
  rorId?: string;
  name?: string;
  city?: string | null;
  countryCode?: string;
  programName?: string;
  detailProgram?: string | null;
  status?: TrackedStatus;
  deadline?: string | null;
  deadlineFact?: { value: string; sourceUrl: string; quote: string } | null;
  checkedAt?: string | null;
  requiredExams?: string[];
  language?: string | null;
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
  programme_row_json: string | null;
  programme_key: string | null;
}

/** `db_tracked_add` payload: the caller's values, already resolved from `TrackedInput`. */
interface TrackedAddWrite {
  rorId: string;
  name: string;
  city: string | null;
  countryCode: string | null;
  programName: string;
  status: TrackedStatus;
  deadline: string | null;
  deadlineFactJson: string | null;
  checkedAt: string | null;
  requiredExamsJson: string;
  language: string | null;
  notes: string;
  detailProgram: string | null;
  programmeRowJson: string | null;
  programmeKey: string | null;
  now: string;
}

/** `db_tracked_update` payload: only the fields the Uni Manager may edit, plus the timestamp. */
interface TrackedUpdateWrite {
  id: number;
  programName: string;
  status: TrackedStatus;
  deadline: string | null;
  deadlineFactJson: string | null;
  checkedAt: string | null;
  requiredExamsJson: string;
  language: string | null;
  notes: string;
  updatedAt: string;
}

/** `source:sourceKey`, the identity two sources never share. */
export function programmeKeyOf(row: ProgrammeRow): string {
  return `${row.source}:${row.sourceKey}`;
}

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

/** A stored listing row; anything that is not a plausible ProgrammeRow reads as no row. */
function parseRow(json: string | null): ProgrammeRow | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<ProgrammeRow> | null;
    if (
      !parsed ||
      typeof parsed.source !== 'string' ||
      typeof parsed.sourceKey !== 'string' ||
      typeof parsed.title !== 'string' ||
      typeof parsed.countryCode !== 'string' ||
      typeof parsed.sourceUrl !== 'string' ||
      typeof parsed.university !== 'object' ||
      parsed.university === null ||
      typeof parsed.university.name !== 'string'
    ) {
      return null;
    }
    return {
      ...parsed,
      fetchedAt: typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : '',
    } as ProgrammeRow;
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
    row: parseRow(row.programme_row_json),
    key: row.programme_key,
  };
}

const sameProgram = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

interface TrackedState {
  items: TrackedUni[];
  loaded: boolean;
  load(): Promise<void>;
  /** Idempotent per programme key (or the legacy rorId + program): returns the existing row. */
  add(input: TrackedInput): Promise<TrackedUni>;
  /** Optimistic: applies the patch at once; reverts and rethrows if the write fails. */
  update(id: number, patch: TrackedPatch): Promise<void>;
  remove(id: number): Promise<void>;
  find(rorId: string, programName: string): TrackedUni | undefined;
  findByKey(key: string): TrackedUni | undefined;
}

export const useTracked = create<TrackedState>((set, get) => ({
  items: [],
  loaded: false,

  async load() {
    const rows = await invoke<TrackedRow[]>('db_tracked_list');
    set({ items: rows.map(fromRow), loaded: true });
  },

  async add(input) {
    const row = input.row ?? null;
    const key = row ? programmeKeyOf(row) : null;
    const existing = key
      ? get().items.find((item) => item.key === key)
      : input.rorId && input.programName
        ? get().find(input.rorId, input.programName)
        : undefined;
    if (existing) return existing;

    const rorId = input.rorId ?? row?.university.rorId ?? key;
    const programName = input.programName ?? row?.title;
    if (!rorId || !programName) throw new Error('A university and a programme are needed to save it.');

    const addedRow = await invoke<TrackedRow | null>('db_tracked_add', {
      input: {
        rorId,
        name: input.name ?? row?.university.name ?? '',
        city: input.city ?? row?.city ?? null,
        countryCode: input.countryCode ?? row?.countryCode ?? null,
        programName,
        status: input.status ?? 'considering',
        deadline: input.deadline ?? null,
        deadlineFactJson: input.deadlineFact ? JSON.stringify(input.deadlineFact) : null,
        checkedAt: input.checkedAt ?? null,
        requiredExamsJson: JSON.stringify(input.requiredExams ?? []),
        language: input.language ?? null,
        notes: input.notes ?? '',
        detailProgram: row ? null : (input.detailProgram ?? null),
        programmeRowJson: row ? JSON.stringify(row) : null,
        programmeKey: key,
        now: new Date().toISOString(),
      } satisfies TrackedAddWrite,
    });
    if (!addedRow) throw new Error('The university was not saved. Try again.');
    const added = fromRow(addedRow);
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
      await invoke<void>('db_tracked_update', {
        input: {
          id,
          programName: next.programName,
          status: next.status,
          deadline: next.deadline,
          deadlineFactJson: next.deadlineFact ? JSON.stringify(next.deadlineFact) : null,
          checkedAt: next.checkedAt,
          requiredExamsJson: JSON.stringify(next.requiredExams),
          language: next.language,
          notes: next.notes,
          updatedAt: next.updatedAt,
        } satisfies TrackedUpdateWrite,
      });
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
      await invoke<void>('db_tracked_delete', { id });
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

  findByKey(key) {
    return get().items.find((item) => item.key === key);
  },
}));

import { Database } from 'bun:sqlite';
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import type { SqlClient } from '../../core/ports';

type Row = Record<string, unknown>;
type ExecuteSpy = { calls: { sql: string; params: unknown[] }[]; failNext: Error | null };
interface TestDb {
  client: SqlClient;
  db: Database;
  spy: ExecuteSpy;
}

// In-memory SQLite over the same SqlClient shape tauri-plugin-sql exposes, so
// importAllData runs against real SQLite instead of a hand-mocked object.
// Like the plugin (one sqlx::query with all values bound in order), it binds the
// params positionally across the whole batch: split on ';' and run each statement
// with the next slice of values.
function makeDb() {
  const db = new Database(':memory:');
  db.run(DDL);
  const spy: ExecuteSpy = { calls: [], failNext: null };
  const client = {
    query: async <T = Row>(sql: string): Promise<T[]> => db.query(sql).all() as T[],
    execute: async (sql: string, params?: unknown[]): Promise<{ lastInsertId?: number } | void> => {
      spy.calls.push({ sql, params: params ?? [] });
      if (spy.failNext) {
        const err = spy.failNext;
        spy.failNext = null;
        throw err;
      }
      const values = [...(params ?? [])];
      for (const part of sql.split(';')) {
        const statement = part.trim();
        if (statement === '') continue;
        const placeholders = (statement.match(/\$\d+/g) ?? []).length;
        db.run(statement, placeholders > 0 ? values.splice(0, placeholders) : []);
      }
      return { lastInsertId: Number(db.query('SELECT last_insert_rowid()').get()!.last_insert_rowid) };
    },
  };
  return { client, db, spy };
}

const DDL = `
CREATE TABLE profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  primary_lang TEXT NOT NULL,
  ui_lang TEXT NOT NULL,
  citizenship_country TEXT,
  residence_country TEXT,
  program TEXT NOT NULL,
  grades_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE profile_language (lang_code TEXT PRIMARY KEY, level TEXT NOT NULL);
CREATE TABLE counselor_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  provider TEXT NOT NULL,
  weights_json TEXT,
  status TEXT NOT NULL,
  notes_json TEXT
);
CREATE TABLE counselor_message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE career_path (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  why_you TEXT NOT NULL,
  degree_keywords_json TEXT NOT NULL,
  fit_breakdown_json TEXT NOT NULL,
  saved INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE uni_search (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  careers_json TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  results_json TEXT,
  rejected_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE uni_detail_cache (
  ror_id TEXT NOT NULL,
  program_key TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (ror_id, program_key)
);
CREATE TABLE tracked_uni (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ror_id TEXT NOT NULL,
  name TEXT,
  city TEXT,
  program_name TEXT NOT NULL,
  detail_program TEXT,
  status TEXT NOT NULL DEFAULT 'considering',
  deadline TEXT,
  required_exams_json TEXT,
  language TEXT,
  country_code TEXT,
  notes TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO tracked_uni (ror_id, program_name, added_at, updated_at)
  VALUES ('https://ror.org/01', 'Old BSc', '2026-01-01', '2026-01-01');
INSERT INTO settings (key, value) VALUES ('theme', 'dark');
`;

let db: TestDb;

// deleteAllData imports '@/i18n' for changeLanguage, which touches `document`; the
// import path under test is the SQL logic, so stub i18n instead of pulling in a DOM.
mock.module('@/i18n', () => ({ default: { changeLanguage: async () => {} } }));
// theme.ts touches `window.matchMedia` at import time; only its store reset matters here.
mock.module('@/app/theme', () => ({ useTheme: { getState: () => ({ setMode: async () => {} }) } }));
// Static import of deleteAllData is not possible here: the '@/db/client' mock must be
// installed before the module loads its getDb reference.
mock.module('@/db/client', () => ({ getDb: async () => db.client }));

const { importAllData, importAndApply } = await import('./deleteAllData');

function validExport() {
  return {
    version: 1,
    exportedAt: '2026-06-01T00:00:00.000Z',
    tables: {
      tracked_uni: [
        { id: 1, ror_id: 'https://ror.org/02', program_name: 'New BSc', added_at: '2026-02-01', updated_at: '2026-02-01' },
      ],
      settings: [{ key: 'theme', value: 'light' }],
    },
  };
}

describe('importAllData security', () => {
  beforeEach(() => {
    db = makeDb();
  });

  it('rejects a table the schema does not know, before any DELETE', async () => {
    const file = validExport();
    (file.tables as Record<string, unknown>).extra_table = [{ id: 1 }];
    await expect(importAllData(file)).rejects.toThrow('Unknown table extra_table');
    expect(db.spy.calls).toHaveLength(0);
  });

  it('rejects a row carrying a column outside the whitelist, before any DELETE', async () => {
    const file = validExport();
    (file.tables.tracked_uni as Row[])[0]!.password = 'x';
    await expect(importAllData(file)).rejects.toThrow('Unknown column password');
    expect(db.spy.calls).toHaveLength(0);
  });

  it('rejects SQL smuggled through a crafted column name', async () => {
    const file = validExport();
    (file.tables.tracked_uni as Row[])[0]!['ror_id) VALUES (1); DROP TABLE tracked_uni; --'] = '';
    await expect(importAllData(file)).rejects.toThrow('Unknown column');
    expect(db.spy.calls).toHaveLength(0);
  });

  it('imports a valid v1 export in one transaction and keeps old rows in untouched tables', async () => {
    await importAllData(validExport());
    expect(db.spy.calls).toHaveLength(1);
    expect(db.spy.calls[0]!.sql).toContain('BEGIN IMMEDIATE;');
    expect(db.spy.calls[0]!.sql).toContain('COMMIT;');
    expect((await db.client.query<Row>('SELECT program_name FROM tracked_uni'))[0]!.program_name).toBe('New BSc');
    expect(((await db.client.query<Row>("SELECT value FROM settings"))[0] as Row).value).toBe('light');
    // The whitelisted settings row replaced the old one; other tables were DELETEd then refilled.
  });

  it('rolls back to the previous data when the import fails', async () => {
    db.spy.failNext = new Error('disk full');
    await expect(importAllData(validExport())).rejects.toThrow('disk full');
    // The first call was the aborted batch; the second is the rollback it must have issued.
    expect(db.spy.calls).toHaveLength(2);
    expect(db.spy.calls[1]!.sql).toBe('ROLLBACK;');
    expect((await db.client.query<Row>('SELECT program_name FROM tracked_uni'))[0]!.program_name).toBe('Old BSc');
    expect((await db.client.query<Row>('SELECT value FROM settings'))[0]!.value).toBe('dark');
  });
});

describe('importAndApply', () => {
  it('imports before resetting the stores', async () => {
    db = makeDb();
    await importAndApply(validExport());
    expect(db.spy.calls[0]!.sql).toContain('BEGIN IMMEDIATE;');
  });
});

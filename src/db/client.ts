import Database from '@tauri-apps/plugin-sql';

let dbPromise: Promise<Database> | null = null;

/** The single SQLite handle shared by all stores. */
export function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = Database.load('sqlite:uniworld.db')
      .then(applyPragmas)
      .catch((err) => {
        dbPromise = null;
        throw err;
      });
  }
  return dbPromise;
}

// One-time pragmas: WAL (concurrent reads), foreign keys, and a busy timeout so
// parallel writes queue instead of failing. Some may be unavailable through the
// plugin, so a failure is logged and never blocks the handle.
async function applyPragmas(db: Database): Promise<Database> {
  const pragmas: Array<[string, string]> = [
    ['journal_mode', 'WAL'],
    ['foreign_keys', 'ON'],
    ['busy_timeout', '5000'],
  ];
  for (const [key, value] of pragmas) {
    try {
      await db.execute(`PRAGMA ${key} = ${value};`);
    } catch (error) {
      console.warn(`PRAGMA ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return db;
}

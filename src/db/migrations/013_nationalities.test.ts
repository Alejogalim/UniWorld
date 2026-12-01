import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = import.meta.dir;
const migration = (name: string) => readFileSync(join(dir, name), 'utf8');

/** A database at the state the plugin leaves it in just before 013 runs. */
function preCutoverDb(citizenship: string, nationalitiesJson: string | null): Database {
  const db = new Database(':memory:');
  db.run(migration('001_init.sql'));
  db.run(migration('011_programme_detail.sql'));
  db.run(
    `INSERT INTO profile (name, primary_lang, ui_lang, citizenship_country, residence_country, program,
                          nationalities_json, created_at, updated_at)
     VALUES ('Ana', 'es', 'es', $citizenship, 'CO', 'IB', $nationalitiesJson, '2026-01-01', '2026-01-01')`,
    { $citizenship: citizenship, $nationalitiesJson: nationalitiesJson },
  );
  db.run(migration('013_nationalities.sql'));
  return db;
}

function profileRow(db: Database) {
  return db.query('SELECT nationalities_json, residence_country FROM profile WHERE id = 1').get() as {
    nationalities_json: string | null;
    residence_country: string | null;
  };
}


describe('migration 013 (nationalities)', () => {
  it('moves a legacy citizenship country into the nationalities list and drops the column', () => {
    const db = preCutoverDb('CO', null);
    const row = profileRow(db);
    expect(JSON.parse(row.nationalities_json!)).toEqual(['CO']);
    expect(row.residence_country).toBe('CO');
    const columns = db.query('PRAGMA table_info(profile)').all() as { name: string }[];
    expect(columns.map((column) => column.name)).not.toContain('citizenship_country');
    db.close();
  });

  it('leaves a profile that already answered nationalities untouched', () => {
    const db = preCutoverDb('CO', '["ES","CO"]');
    expect(JSON.parse(profileRow(db).nationalities_json!)).toEqual(['ES', 'CO']);
    db.close();
  });

  it('ignores a blank citizenship country', () => {
    const db = preCutoverDb('  ', null);
    expect(profileRow(db).nationalities_json).toBeNull();
    db.close();
  });
});

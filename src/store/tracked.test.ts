import { beforeEach, describe, expect, it, mock } from 'bun:test';

/** A write that waits until the test rejects it, so concurrent local changes can happen first. */
let pendingWrite: { reject: (err: Error) => void } | null = null;

mock.module('@/db/client', () => ({
  getDb: async () => ({
    select: async () => [],
    execute: () =>
      new Promise((_resolve, reject) => {
        pendingWrite = { reject };
      }),
  }),
}));

const { useTracked } = await import('./tracked');

async function writeStarted(): Promise<{ reject: (err: Error) => void }> {
  while (!pendingWrite) await new Promise((resolve) => setTimeout(resolve, 0));
  return pendingWrite;
}

function row(id: number, notes = '') {
  return {
    id,
    rorId: `https://ror.org/00000000${id}`,
    name: `Uni ${id}`,
    city: null,
    countryCode: 'ES',
    programName: 'BSc Law',
    detailProgram: null,
    status: 'considering' as const,
    deadline: null,
    requiredExams: [],
    language: null,
    notes,
    addedAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
}

describe('tracked store rollback', () => {
  beforeEach(() => {
    pendingWrite = null;
    useTracked.setState({ items: [row(1), row(2), row(3)], loaded: true });
  });

  it('restores only the failed row when an update is rejected', async () => {
    const pending = useTracked.getState().update(2, { notes: 'mine' });
    const write = await writeStarted();
    // Another row changes while the write is still pending.
    useTracked.setState((s) => ({ items: s.items.map((i) => (i.id === 3 ? { ...i, notes: 'theirs' } : i)) }));
    write.reject(new Error('disk full'));

    await expect(pending).rejects.toThrow('disk full');
    const items = useTracked.getState().items;
    expect(items.find((i) => i.id === 2)?.notes).toBe('');
    expect(items.find((i) => i.id === 3)?.notes).toBe('theirs');
  });

  it('puts a removed row back at its old position when the delete is rejected', async () => {
    const pending = useTracked.getState().remove(2);
    expect(useTracked.getState().items.map((i) => i.id)).toEqual([1, 3]);
    const write = await writeStarted();
    // A row added meanwhile must survive the rollback.
    useTracked.setState((s) => ({ items: [...s.items, row(4)] }));
    write.reject(new Error('locked'));

    await expect(pending).rejects.toThrow('locked');
    expect(useTracked.getState().items.map((i) => i.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('tracked facts', () => {
  it('round-trips deadlineFact and checkedAt through add and update', async () => {
    const rows: { sql: string; args: unknown[] }[] = [];
    mock.module('@/db/client', () => ({
      getDb: async () => ({
        select: async () => [
          {
            id: 9,
            ror_id: 'https://ror.org/009',
            name: 'Uni Nine',
            city: null,
            country_code: 'DE',
            program_name: 'BSc Physics',
            detail_program: null,
            status: 'considering',
            deadline: '2027-09-15',
            deadline_fact_json: JSON.stringify({
              value: '15 September 2027',
              sourceUrl: 'https://uni.example',
              quote: 'Deadline 15 September 2027',
            }),
            checked_at: '2026-11-25',
            required_exams_json: '[]',
            language: null,
            notes: '',
            added_at: '2026-11-01',
            updated_at: '2026-11-25',
          },
        ],
        execute: async (sql: string, args: unknown[]) => {
          rows.push({ sql, args });
        },
      }),
    }));
    const { useTracked: fresh } = await import('./tracked');

    await fresh.getState().load();
    const loaded = fresh.getState().items[0];
    expect(loaded.deadlineFact).toEqual({
      value: '15 September 2027',
      sourceUrl: 'https://uni.example',
      quote: 'Deadline 15 September 2027',
    });
    expect(loaded.checkedAt).toBe('2026-11-25');

    // add carries a fact into the INSERT
    rows.length = 0;
    await fresh.getState().add({
      rorId: 'https://ror.org/010',
      name: 'Uni Ten',
      city: null,
      countryCode: 'ES',
      programName: 'BSc Law',
      deadline: null,
      deadlineFact: { value: 'Fall 2027', sourceUrl: 'https://b.example', quote: 'Fall 2027' },
      checkedAt: '2026-11-20',
      requiredExams: [],
      language: null,
    });
    expect(rows[0].sql).toContain('deadline_fact_json');
    expect(rows[0].args).toContain(JSON.stringify({ value: 'Fall 2027', sourceUrl: 'https://b.example', quote: 'Fall 2027' }));

    // update replaces the fact
    rows.length = 0;
    await fresh.getState().update(9, { deadlineFact: null, checkedAt: null });
    expect(rows[0].sql).toContain('deadline_fact_json');
    expect(rows[0].args).toContain(null);
  });

  it('reads corrupt or malformed fact JSON as no fact', async () => {
    mock.module('@/db/client', () => ({
      getDb: async () => ({
        select: async () => [
          {
            id: 11,
            ror_id: 'https://ror.org/011',
            name: 'Uni Eleven',
            city: null,
            country_code: 'FR',
            program_name: 'BSc Math',
            detail_program: null,
            status: 'considering',
            deadline: null,
            deadline_fact_json: '{not json',
            checked_at: null,
            required_exams_json: '[]',
            language: null,
            notes: '',
            added_at: '2026-11-01',
            updated_at: '2026-11-01',
          },
          {
            id: 12,
            ror_id: 'https://ror.org/012',
            name: 'Uni Twelve',
            city: null,
            country_code: 'FR',
            program_name: 'BSc Chem',
            detail_program: null,
            status: 'considering',
            deadline: null,
            deadline_fact_json: JSON.stringify({ value: 'x' }),
            checked_at: '2026-01-01',
            required_exams_json: '[]',
            language: null,
            notes: '',
            added_at: '2026-11-01',
            updated_at: '2026-11-01',
          },
        ],
        execute: async () => undefined,
      }),
    }));
    const { useTracked: fresh } = await import('./tracked');
    await fresh.getState().load();
    const items = fresh.getState().items;
    expect(items.find((i) => i.id === 11)?.deadlineFact).toBe(null);
    expect(items.find((i) => i.id === 12)?.deadlineFact).toBe(null);
    expect(items.find((i) => i.id === 12)?.checkedAt).toBe('2026-01-01');
  });
});
